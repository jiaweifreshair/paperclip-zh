import { createHash, randomUUID } from "node:crypto";
import type { EnvSecretRefBinding, PluginContext } from "@paperclipai/plugin-sdk";
import {
  FeishuApiError,
  fetchFeishuSourceContent,
  fetchTenantAccessToken,
  type FeishuRegion,
  type FeishuSourceConfig,
  type FeishuSourceType,
  type FetchLike,
} from "./client.js";
import type { BusinessEntityStore } from "../entities/store.js";
import type { CompanyEventStream } from "../events/stream.js";
import type { DecisionMemoryStore } from "../memory/decisions.js";
import { detectSensitiveLeak } from "../flows/engine.js";
import { MANUAL_VALID_UNTIL_MS, parseManualSource, SourceError } from "./manual.js";

const SYNC_PERIOD_MS = 5 * 60_000;
const LEASE_WINDOW_MS = 10 * 60_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60_000;

export type FeishuSourceRow = {
  id: string;
  companyId: string;
  sourceKey: string;
  sourceType: FeishuSourceType | "manual";
  title: string;
  body: string;
  contentHash: string;
  rev: number;
  leaseUntilMs: number;
  lastVerifiedMs: number;
  nextSyncMs: number;
  backoffAttempts: number;
  lastError: string | null;
  reviewRequired: boolean;
  syncToWiki: boolean;
  grants: string[];
  config: FeishuSourceConfig;
};

function table(ctx: PluginContext): string {
  return `${ctx.db.namespace}.feishu_sources`;
}

function asJson<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return (value ?? fallback) as T;
}

function mapSource(row: Record<string, unknown>): FeishuSourceRow {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    sourceKey: String(row.source_key),
    sourceType: String(row.source_type) as FeishuSourceRow["sourceType"],
    title: String(row.title ?? ""),
    body: String(row.body ?? ""),
    contentHash: String(row.content_hash ?? ""),
    rev: Number(row.rev),
    leaseUntilMs: Number(row.lease_until_ms ?? 0),
    lastVerifiedMs: Number(row.last_verified_ms ?? 0),
    nextSyncMs: Number(row.next_sync_ms ?? 0),
    backoffAttempts: Number(row.backoff_attempts ?? 0),
    lastError: row.last_error ? String(row.last_error) : null,
    reviewRequired: Boolean(row.review_required),
    syncToWiki: Boolean(row.sync_to_wiki),
    grants: asJson<string[]>(row.grants, []),
    config: asJson<FeishuSourceConfig>(row.config, {} as FeishuSourceConfig),
  };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function isPermanentConfigError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const name = err.name ?? "";
  const msg = err.message ?? "";
  return (
    name === "InvocationScopeDeniedError" ||
    name === "InvalidSecretRefError" ||
    /binding_missing|binding_ambiguous|secret is not bound|invalid secret|not configured/i.test(msg)
  );
}

export class FeishuSyncService {
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;
  private readonly entities?: BusinessEntityStore;
  private readonly memories?: DecisionMemoryStore;
  private readonly events?: CompanyEventStream;

  constructor(
    private readonly ctx: PluginContext,
    deps: {
      fetchFn?: FetchLike;
      now?: () => number;
      entities?: BusinessEntityStore;
      memories?: DecisionMemoryStore;
      events?: CompanyEventStream;
    } = {},
  ) {
    this.fetchFn = deps.fetchFn ?? ((url, init) => ctx.http.fetch(url, init));
    this.now = deps.now ?? (() => Date.now());
    this.entities = deps.entities;
    this.memories = deps.memories;
    this.events = deps.events;
  }

  private async resolveFeishuSecrets(
    companyId: string,
    sourceConfig: FeishuSourceConfig,
  ): Promise<{ appId: string; appSecret: string; region: FeishuRegion }> {
    let appIdRef = sourceConfig.appIdSecretRef;
    let appSecretRef = sourceConfig.appSecretRef;
    let region: FeishuRegion = sourceConfig.region === "intl" ? "intl" : "cn";

    if ((!appIdRef || !appSecretRef) && typeof this.ctx.config?.get === "function") {
      const cfg = (await this.ctx.config.get(companyId)) as {
        feishu?: { appId?: unknown; appSecret?: unknown; region?: string };
      };
      appIdRef = appIdRef ?? cfg?.feishu?.appId;
      appSecretRef = appSecretRef ?? cfg?.feishu?.appSecret;
      if (!sourceConfig.region && cfg?.feishu?.region === "intl") region = "intl";
    }

    if (!appIdRef || !appSecretRef) {
      throw new FeishuApiError(
        "invalid",
        "Feishu secret bindings are not configured. Configure feishu.appId and feishu.appSecret in plugin settings.",
      );
    }

    try {
      const appId = await this.ctx.secrets.resolve(
        appIdRef as string | EnvSecretRefBinding,
        { companyId, configPath: "feishu.appId" },
      );
      const appSecret = await this.ctx.secrets.resolve(
        appSecretRef as string | EnvSecretRefBinding,
        { companyId, configPath: "feishu.appSecret" },
      );
      return { appId, appSecret, region };
    } catch (err) {
      if (isPermanentConfigError(err)) {
        throw new FeishuApiError("invalid", err instanceof Error ? err.message : String(err));
      }
      throw err;
    }
  }

  async connect(
    companyId: string,
    input: {
      sourceKey: string;
      sourceType: FeishuSourceType;
      region?: FeishuRegion;
      title?: string;
      token: string;
      tableId?: string;
      recordId?: string;
      viewId?: string;
      appIdSecretRef?: unknown;
      appSecretRef?: unknown;
      grants?: string[];
      syncToWiki?: boolean;
    },
  ) {
    if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(input.sourceKey)) {
      throw new Error("Invalid sourceKey format");
    }
    if (!["docx", "wiki", "bitable", "minutes"].includes(input.sourceType) || input.sourceKey.startsWith("manual:")) {
      throw new Error("Invalid Feishu source type or reserved manual source key");
    }
    const region: FeishuRegion | undefined =
      input.region === "intl" ? "intl" : input.region === "cn" ? "cn" : undefined;
    const config: FeishuSourceConfig = {
      sourceType: input.sourceType,
      token: input.token.trim(),
      ...(region ? { region } : {}),
      ...(input.tableId ? { tableId: input.tableId.trim() } : {}),
      ...(input.recordId ? { recordId: input.recordId.trim() } : {}),
      ...(input.viewId ? { viewId: input.viewId.trim() } : {}),
      ...(input.appIdSecretRef ? { appIdSecretRef: input.appIdSecretRef } : {}),
      ...(input.appSecretRef ? { appSecretRef: input.appSecretRef } : {}),
    };

    const existing = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${table(this.ctx)} WHERE company_id = $1 AND source_key = $2`,
      [companyId, input.sourceKey],
    );
    if (existing[0]?.source_type === "manual") throw new Error("Cannot reconnect a manual source to Feishu.");
    const id = existing[0] ? String(existing[0].id) : randomUUID();
    const grants = [...new Set((input.grants ?? []).map((g) => g.trim()).filter(Boolean))];
    const syncToWiki = Boolean(input.syncToWiki);
    if (syncToWiki && grants.length > 0) {
      throw new Error(
        "Restricted Feishu sources with non-empty grants cannot enable syncToWiki (company-wide LLM Wiki is readable by all members).",
      );
    }

    if (existing[0]) {
      await this.ctx.db.execute(
        `UPDATE ${table(this.ctx)}
         SET source_type = $1, title = $2, grants = $3::jsonb, sync_to_wiki = $4,
             config = $5::jsonb, rev = rev + 1, updated_at = now()
         WHERE company_id = $6 AND id = $7`,
        [
          input.sourceType,
          input.title?.trim() ?? String(existing[0].title ?? ""),
          JSON.stringify(grants),
          syncToWiki,
          JSON.stringify(config),
          companyId,
          id,
        ],
      );
      // Immediately propagate narrowed/updated ACL grants to indexed entities BEFORE network sync
      // so transient Feishu outages or review_required states never leave stale entity grants open!
      await this.entities?.updateGrantsBySource(companyId, id, grants);
      if (!syncToWiki || grants.length > 0) {
        await this.revokePaperclipWikiDocument(companyId, id);
      }
    } else {
      await this.ctx.db.execute(
        `INSERT INTO ${table(this.ctx)}
         (id, company_id, source_key, source_type, title, grants, sync_to_wiki, config)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb)`,
        [
          id,
          companyId,
          input.sourceKey,
          input.sourceType,
          input.title?.trim() ?? "",
          JSON.stringify(grants),
          syncToWiki,
          JSON.stringify(config),
        ],
      );
    }

    return this.syncSource(companyId, id);
  }

  /**
   * Architectural guarantees vs legacy feed-refresh.ts:
   * 1. Transient/429 failure PRESERVES remaining `lease_until_ms` grace window and applies
   *    exponential backoff instead of blacking out the workspace immediately.
   * 2. Post-expiry content changes set `review_required = true` while PRESERVING `grants`
   *    (never wipes ACL grants to `[]`). Acknowledging review requires admin role AND an
   *    explicit `expectedContentHash` matching the live content hash.
   * 3. Explicit permission denial (403/404) revokes cached content AND immediately purges
   *    indexed `business_entities` for that source so revoked data cannot leak.
   * 4. Permanent configuration/secret-binding errors fail clearly instead of entering an
   *    infinite transient retry loop.
   */
  async syncSource(
    companyId: string,
    sourceId: string,
    options: {
      acknowledgeReview?: boolean;
      expectedContentHash?: string;
      callerIsAdmin?: boolean;
    } = {},
  ) {
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${table(this.ctx)} WHERE company_id = $1 AND id = $2`,
      [companyId, sourceId],
    );
    if (!rows[0]) throw new Error(`Feishu source ${sourceId} not found`);
    const current = mapSource(rows[0]);
    if (current.sourceType === "manual") throw new Error("Cannot sync a manual source from Feishu.");
    const now = this.now();

    if (options.acknowledgeReview) {
      if (!options.callerIsAdmin) {
        throw new Error("Only a company administrator can acknowledge post-expiry Feishu review.");
      }
      if (!options.expectedContentHash?.trim()) {
        throw new Error(
          `acknowledgeReview requires expectedContentHash (current inspected hash: ${current.contentHash || "none"}) so unseen live edits are never silently approved.`,
        );
      }
    }

    try {
      const { appId, appSecret, region } = await this.resolveFeishuSecrets(companyId, current.config);
      const token = await fetchTenantAccessToken(this.fetchFn, appId, appSecret, region);
      const fetched = await fetchFeishuSourceContent(this.fetchFn, token, {
        ...current.config,
        region,
      });
      const nextHash = sha256(fetched.body);

      if (
        options.acknowledgeReview &&
        options.expectedContentHash!.trim() !== nextHash
      ) {
        throw new FeishuApiError(
          "invalid",
          `Feishu content changed concurrently before review acknowledgement (expected ${options.expectedContentHash!.trim()}, live ${nextHash}); re-inspect and re-acknowledge.`,
        );
      }

      const changed = current.contentHash !== "" && nextHash !== current.contentHash;
      const leaseExpired = current.leaseUntilMs > 0 && current.leaseUntilMs <= now;
      const reviewRequired = options.acknowledgeReview
        ? false
        : current.reviewRequired || (changed && leaseExpired);

      const nextRev = changed ? current.rev + 1 : current.rev;
      const leaseUntilMs = now + LEASE_WINDOW_MS;
      const nextSyncMs = now + SYNC_PERIOD_MS;

      const updated = await this.ctx.db.execute(
        `UPDATE ${table(this.ctx)}
         SET title = $1,
             body = $2,
             content_hash = $3,
             rev = $4,
             lease_until_ms = $5,
             last_verified_ms = $6,
             next_sync_ms = $7,
             backoff_attempts = 0,
             last_error = NULL,
             review_required = $8,
             updated_at = now()
         WHERE company_id = $9 AND id = $10 AND rev = $11`,
        [
          fetched.title || current.title,
          fetched.body,
          nextHash,
          nextRev,
          leaseUntilMs,
          now,
          nextSyncMs,
          reviewRequired,
          companyId,
          sourceId,
          current.rev,
        ],
      );
      if (updated.rowCount !== 1) {
        return {
          status: "conflict" as const,
          sourceId,
          rev: current.rev,
          error: "Concurrent update or revocation detected during Feishu sync; retry.",
          leaseUntilMs: current.leaseUntilMs,
          grantsPreserved: current.grants.length,
        };
      }

      let indexedEntities = 0;
      if (!reviewRequired && this.entities) {
        const syncedEntities = await this.entities.indexFromFeishuBody(
          companyId,
          sourceId,
          nextRev,
          leaseUntilMs,
          fetched.body,
          current.grants,
        );
        indexedEntities = syncedEntities.length;
      }

      // Stage 4/5: Only unrestricted (`grants.length === 0`), reviewed, leak-free sources
      // may sync into company-wide Paperclip issue documents for LLM Wiki ingestion.
      let wikiDocumentSynced = false;
      let wikiIssueId: string | null = null;
      const wikiBlockedLeak = current.syncToWiki ? detectSensitiveLeak(fetched.body) : null;
      if (current.syncToWiki && current.grants.length === 0 && !reviewRequired && !wikiBlockedLeak) {
        wikiIssueId = await this.syncDocumentToPaperclipWiki(
          companyId,
          sourceId,
          current.sourceKey,
          fetched.title || current.title || current.sourceKey,
          fetched.body,
          nextRev,
        );
        wikiDocumentSynced = Boolean(wikiIssueId);
      } else if (current.syncToWiki) {
        await this.revokePaperclipWikiDocument(companyId, sourceId);
      }

      await this.events?.emit(
        companyId,
        reviewRequired ? "feishu.review_required" : "feishu.synced",
        "feishu_source",
        sourceId,
        { rev: nextRev, changed, indexedEntities, contentHash: nextHash, wikiDocumentSynced, wikiIssueId },
      );

      return {
        status: reviewRequired ? ("review_required" as const) : ("synced" as const),
        sourceId,
        rev: nextRev,
        contentHash: nextHash,
        changed,
        leaseUntilMs,
        grantsPreserved: current.grants.length,
        reviewRequired,
        indexedEntities,
        wikiDocumentSynced,
        wikiIssueId,
      };
    } catch (err) {
      const apiErr =
        err instanceof FeishuApiError
          ? err
          : new FeishuApiError(
              isPermanentConfigError(err) ? "invalid" : "transient",
              err instanceof Error ? err.message : String(err),
            );

      if (apiErr.kind === "denied") {
        await this.ctx.db.execute(
          `UPDATE ${table(this.ctx)}
           SET body = '',
               content_hash = '',
               lease_until_ms = 0,
               next_sync_ms = $1,
               backoff_attempts = backoff_attempts + 1,
               last_error = $2,
               rev = rev + 1,
               updated_at = now()
           WHERE company_id = $3 AND id = $4 AND rev = $5`,
          [now + MAX_BACKOFF_MS, apiErr.message, companyId, sourceId, current.rev],
        );
        // Immediately revoke indexed business entities, derived decision memories, AND synced wiki doc!
        await this.entities?.revokeBySource(companyId, sourceId);
        await this.memories?.revokeBySource(companyId, sourceId);
        if (current.syncToWiki) {
          await this.revokePaperclipWikiDocument(companyId, sourceId);
        }
        await this.events?.emit(companyId, "feishu.revoked", "feishu_source", sourceId, {
          errorKind: apiErr.kind,
          status: apiErr.status ?? null,
        });
        return {
          status: "revoked" as const,
          sourceId,
          error: apiErr.message,
          leaseUntilMs: 0,
          grantsPreserved: current.grants.length,
        };
      }

      if (apiErr.kind === "invalid") {
        await this.ctx.db.execute(
          `UPDATE ${table(this.ctx)}
           SET next_sync_ms = $1,
               last_error = $2,
               updated_at = now()
           WHERE company_id = $3 AND id = $4`,
          [now + MAX_BACKOFF_MS, apiErr.message, companyId, sourceId],
        );
        return {
          status: "config_error" as const,
          sourceId,
          error: apiErr.message,
          leaseUntilMs: current.leaseUntilMs,
          grantsPreserved: current.grants.length,
        };
      }

      // Transient or rate_limited: PRESERVE existing `lease_until_ms` grace window!
      const attempts = current.backoffAttempts + 1;
      const backoffMs =
        apiErr.retryAfterMs ??
        Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(attempts - 1, 5));
      const preservedLease = current.leaseUntilMs;

      await this.ctx.db.execute(
        `UPDATE ${table(this.ctx)}
         SET next_sync_ms = $1,
             backoff_attempts = $2,
             last_error = $3,
             updated_at = now()
         WHERE company_id = $4 AND id = $5`,
        [now + backoffMs, attempts, apiErr.message, companyId, sourceId],
      );

      return {
        status: preservedLease > now ? ("grace_preserved" as const) : ("lease_expired" as const),
        sourceId,
        error: apiErr.message,
        leaseUntilMs: preservedLease,
        nextRetryInMs: backoffMs,
        grantsPreserved: current.grants.length,
      };
    }
  }

  async saveManualSource(companyId: string, userId: string, params: Record<string, unknown>) {
    const { sourceId, expectedRev, title, body, grants } = parseManualSource(params);
    const id = sourceId ?? randomUUID();
    const contentHash = sha256(body);
    const now = this.now();
    const rev = (expectedRev ?? 0) + 1;
    const conflict = "资料版本或权限已变更，请重新打开后再编辑。";
    const adminTable = `${this.ctx.db.namespace}.org_admins`;
    // Recheck admin status, type, lease and revision in the write itself. A stale
    // edit must never restore access after an admin handover or grant change.
    if (sourceId) {
      const current = await this.readSource(companyId, id, undefined, { callerIsAdmin: true });
      if (current.sourceType !== "manual") throw new SourceError("飞书原件只读，如需编辑请另存副本。");
      if (current.rev !== expectedRev) throw new SourceError(conflict);
      // Do not invalidate an active case just because the editor saved unchanged text.
      if (current.title === title && current.body === body && current.grants.length === grants.length
        && current.grants.every((role, index) => role === grants[index])) {
        return current;
      }
      const result = await this.ctx.db.execute(
        `UPDATE ${table(this.ctx)}
         SET body = $1, title = $2, content_hash = $3, grants = $4::jsonb,
             rev = rev + 1, last_verified_ms = $5, updated_at = now()
         WHERE company_id = $6 AND id = $7 AND rev = $8 AND source_type = 'manual'
           AND NOT review_required AND lease_until_ms > $5
           AND EXISTS (SELECT 1 FROM ${adminTable} WHERE company_id = $6 AND user_id = $9 AND status = 'active')`,
        [body, title, contentHash, JSON.stringify(grants), now, companyId, id, expectedRev, userId],
      );
      if (result.rowCount !== 1) throw new SourceError(conflict);
      await this.memories?.revokeBySource(companyId, id, rev);
    } else {
      const result = await this.ctx.db.execute(
        `INSERT INTO ${table(this.ctx)}
         (id, company_id, source_key, source_type, title, grants, body, content_hash,
          lease_until_ms, last_verified_ms, next_sync_ms)
         SELECT $1, $2, $3, 'manual', $4, $5::jsonb, $6, $7, $8, $9, $8
         WHERE EXISTS (SELECT 1 FROM ${adminTable} WHERE company_id = $2 AND user_id = $10 AND status = 'active')`,
        [id, companyId, `manual:${id}`, title, JSON.stringify(grants), body, contentHash, MANUAL_VALID_UNTIL_MS, now, userId],
      );
      if (result.rowCount !== 1) throw new SourceError(conflict);
    }
    await this.entities?.indexFromFeishuBody(companyId, id, rev, MANUAL_VALID_UNTIL_MS, body, grants, { manual: true });
    await this.events?.emit(companyId, sourceId ? "source.updated" : "source.created", "manual_source", id, { rev, userId });
    const saved = await this.readSource(companyId, id, undefined, { callerIsAdmin: true });
    if (saved.rev !== rev) throw new SourceError(conflict);
    return saved;
  }

  async listReadableSources(
    companyId: string,
    options: { callerIsAdmin: boolean; callerRoles: string[]; query?: string; limit?: number },
  ) {
    const query = options.query?.trim().toLowerCase();
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 20)));
    const roles = new Set(options.callerRoles);
    const now = this.now();
    const sources = (await this.listSourcesMetadata(companyId))
      .filter((s) => !s.reviewRequired && s.leaseUntilMs > now
        && (options.callerIsAdmin || !s.grants.length || s.grants.some((role) => roles.has(role)))
        && (!query || s.title.toLowerCase().includes(query)))
      .slice(0, limit)
      .map(({ id, sourceType, title, rev }) => ({ id, sourceType, title, rev }));
    return { sources };
  }

  async readSource(
    companyId: string,
    sourceId: string,
    roleKey?: string,
    options: { callerIsAdmin?: boolean; callerRoles?: string[] } = {},
  ) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sourceId)) {
      throw new SourceError("Invalid sourceId");
    }
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${table(this.ctx)} WHERE company_id = $1 AND id = $2`,
      [companyId, sourceId],
    );
    if (!rows[0]) throw new SourceError(`Source ${sourceId} not found`);
    const src = mapSource(rows[0]);

    // Fail CLOSED: restricted sources require either company admin or an authorized server-verified role.
    if (src.grants.length > 0 && !options.callerIsAdmin) {
      const effectiveRoles = new Set<string>(
        [...(options.callerRoles ?? []), ...(roleKey ? [roleKey] : [])]
          .map((r) => r.trim())
          .filter(Boolean),
      );
      if (!src.grants.some((g) => effectiveRoles.has(g))) {
        throw new SourceError(`Not authorized to read restricted source ${sourceId}`);
      }
    }
    if (src.reviewRequired) {
      throw new SourceError(
        `Feishu source ${sourceId} changed while lease was expired; admin must acknowledge review.`,
      );
    }
    if (src.leaseUntilMs <= this.now()) {
      throw new SourceError(
        `Feishu source ${sourceId} lease expired or access revoked. Run zhimai_feishu_sync.`,
      );
    }

    return {
      id: src.id,
      sourceKey: src.sourceKey,
      sourceType: src.sourceType,
      title: src.title,
      rev: src.rev,
      contentHash: src.contentHash,
      leaseUntilMs: src.leaseUntilMs,
      syncToWiki: src.syncToWiki,
      grants: src.grants,
      body: src.body,
    };
  }

  async listSourcesMetadata(companyId: string) {
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT id, company_id, source_key, source_type, title, content_hash, rev,
              lease_until_ms, last_verified_ms, review_required, sync_to_wiki, grants
       FROM ${table(this.ctx)}
       WHERE company_id = $1
       ORDER BY updated_at DESC`,
      [companyId],
    );
    return rows.map((r) => ({
      id: String(r.id),
      sourceKey: String(r.source_key),
      sourceType: String(r.source_type) as FeishuSourceRow["sourceType"],
      title: String(r.title ?? ""),
      contentHash: String(r.content_hash ?? ""),
      rev: Number(r.rev ?? 1),
      leaseUntilMs: Number(r.lease_until_ms ?? 0),
      lastVerifiedMs: Number(r.last_verified_ms ?? 0),
      reviewRequired: Boolean(r.review_required),
      syncToWiki: Boolean(r.sync_to_wiki),
      grants: asJson<string[]>(r.grants, []),
    }));
  }

  async syncDue(companyId?: string) {
    const now = this.now();
    const rows = companyId
      ? await this.ctx.db.query<{ id: string; company_id: string }>(
          `SELECT id, company_id FROM ${table(this.ctx)}
           WHERE company_id = $1 AND next_sync_ms <= $2 AND source_type <> 'manual'
           ORDER BY next_sync_ms ASC LIMIT 25`,
          [companyId, now],
        )
      : await this.ctx.db.query<{ id: string; company_id: string }>(
          `SELECT id, company_id FROM ${table(this.ctx)}
           WHERE next_sync_ms <= $1 AND source_type <> 'manual'
           ORDER BY next_sync_ms ASC LIMIT 25`,
          [now],
        );

    const results = [];
    for (const row of rows) {
      results.push(await this.syncSource(row.company_id, row.id));
    }
    return results;
  }

  private async syncDocumentToPaperclipWiki(
    companyId: string,
    sourceId: string,
    sourceKey: string,
    title: string,
    body: string,
    rev: number,
  ): Promise<string | null> {
    if (
      typeof this.ctx.issues?.list !== "function" ||
      typeof this.ctx.issues?.create !== "function" ||
      typeof this.ctx.issues?.documents?.upsert !== "function"
    ) {
      return null;
    }
    const originKind: `plugin:${string}` = `plugin:${this.ctx.manifest.id}:feishu_source`;
    try {
      const existing = await this.ctx.issues.list({
        companyId,
        originKind,
        originId: sourceId,
        includePluginOperations: true,
        limit: 1,
      });
      let wikiProjectId: string | undefined;
      if (typeof this.ctx.config?.get === "function") {
        try {
          const cfg = (await this.ctx.config.get(companyId)) as {
            feishu?: { wikiProjectId?: unknown };
          };
          if (typeof cfg?.feishu?.wikiProjectId === "string" && cfg.feishu.wikiProjectId.trim()) {
            wikiProjectId = cfg.feishu.wikiProjectId.trim();
          }
        } catch {
          // Optional config lookup
        }
      }
      let issueId = existing[0]?.id ?? null;
      if (!issueId) {
        const created = await this.ctx.issues.create({
          companyId,
          title: `[飞书知识源] ${title}`,
          description: `由 @zhimai/plugin-org 托管的飞书知识同步源（sourceKey=${sourceKey}, sourceId=${sourceId}）。最新核验版本已写入附件文档供 LLM Wiki 自动蒸馏。`,
          status: "todo",
          priority: "low",
          ...(wikiProjectId ? { projectId: wikiProjectId } : {}),
          originKind,
          originId: sourceId,
        });
        issueId = created.id;
      }
      await this.ctx.issues.documents.upsert({
        issueId,
        key: "feishu-source",
        title: `${title} (rev ${rev})`,
        body,
        format: "markdown",
        changeSummary: `Synced verified Feishu source ${sourceKey} revision ${rev}`,
        companyId,
      });
      return issueId;
    } catch {
      return null;
    }
  }

  private async revokePaperclipWikiDocument(companyId: string, sourceId: string): Promise<void> {
    if (
      typeof this.ctx.issues?.list !== "function" ||
      typeof this.ctx.issues?.documents?.delete !== "function"
    ) {
      return;
    }
    const originKind: `plugin:${string}` = `plugin:${this.ctx.manifest.id}:feishu_source`;
    try {
      const existing = await this.ctx.issues.list({
        companyId,
        originKind,
        originId: sourceId,
        includePluginOperations: true,
        limit: 1,
      });
      const issueId = existing[0]?.id;
      if (!issueId) return;
      await this.ctx.issues.documents.delete(issueId, "feishu-source", companyId);
      if (typeof this.ctx.issues.update === "function") {
        await this.ctx.issues.update(
          issueId,
          {
            status: "cancelled",
            description: `飞书知识源（sourceId=${sourceId}）已在飞书侧撤权（403/404），对应文档已自动清除。`,
          },
          companyId,
        );
      }
    } catch {
      // Best-effort cleanup of wiki document on revocation.
    }
  }
}
