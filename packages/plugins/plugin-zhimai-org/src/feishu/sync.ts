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

const SYNC_PERIOD_MS = 5 * 60_000;
const LEASE_WINDOW_MS = 10 * 60_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60_000;

export type FeishuSourceRow = {
  id: string;
  companyId: string;
  sourceKey: string;
  sourceType: FeishuSourceType;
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
    sourceType: String(row.source_type) as FeishuSourceType,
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
  private readonly events?: CompanyEventStream;

  constructor(
    private readonly ctx: PluginContext,
    deps: {
      fetchFn?: FetchLike;
      now?: () => number;
      entities?: BusinessEntityStore;
      events?: CompanyEventStream;
    } = {},
  ) {
    this.fetchFn = deps.fetchFn ?? ((url, init) => ctx.http.fetch(url, init));
    this.now = deps.now ?? (() => Date.now());
    this.entities = deps.entities;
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
    const id = existing[0] ? String(existing[0].id) : randomUUID();
    const grants = [...new Set((input.grants ?? []).map((g) => g.trim()).filter(Boolean))];

    if (existing[0]) {
      await this.ctx.db.execute(
        `UPDATE ${table(this.ctx)}
         SET source_type = $1, title = $2, grants = $3::jsonb, sync_to_wiki = $4,
             config = $5::jsonb, updated_at = now()
         WHERE company_id = $6 AND id = $7`,
        [
          input.sourceType,
          input.title?.trim() ?? String(existing[0].title ?? ""),
          JSON.stringify(grants),
          Boolean(input.syncToWiki),
          JSON.stringify(config),
          companyId,
          id,
        ],
      );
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
          Boolean(input.syncToWiki),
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
    const now = this.now();

    if (options.acknowledgeReview) {
      if (options.callerIsAdmin === false) {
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

      await this.ctx.db.execute(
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
         WHERE company_id = $9 AND id = $10`,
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
        ],
      );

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

      await this.events?.emit(
        companyId,
        reviewRequired ? "feishu.review_required" : "feishu.synced",
        "feishu_source",
        sourceId,
        { rev: nextRev, changed, indexedEntities, contentHash: nextHash },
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
           WHERE company_id = $3 AND id = $4`,
          [now + MAX_BACKOFF_MS, apiErr.message, companyId, sourceId],
        );
        // Immediately revoke indexed business entities so 403/404 data cannot leak!
        await this.entities?.revokeBySource(companyId, sourceId);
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

  async readSource(
    companyId: string,
    sourceId: string,
    roleKey?: string,
    options: { callerIsAdmin?: boolean } = {},
  ) {
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${table(this.ctx)} WHERE company_id = $1 AND id = $2`,
      [companyId, sourceId],
    );
    if (!rows[0]) throw new Error(`Feishu source ${sourceId} not found`);
    const src = mapSource(rows[0]);

    // Fail CLOSED: restricted sources require either company admin or an authorized roleKey.
    if (src.grants.length > 0 && !options.callerIsAdmin) {
      const normalizedRole = roleKey?.trim();
      if (!normalizedRole || !src.grants.includes(normalizedRole)) {
        throw new Error(
          `Not authorized to read restricted Feishu source ${sourceId} (role "${normalizedRole ?? ""}" not in grants)`,
        );
      }
    }
    if (src.reviewRequired) {
      throw new Error(
        `Feishu source ${sourceId} changed while lease was expired; admin must acknowledge review for hash ${src.contentHash} (grants preserved).`,
      );
    }
    if (src.leaseUntilMs <= this.now()) {
      throw new Error(
        `Feishu source ${sourceId} lease expired (${src.lastError ?? "sync required"}). Run zhimai_feishu_sync.`,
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

  async syncDue(companyId?: string) {
    const now = this.now();
    const rows = companyId
      ? await this.ctx.db.query<{ id: string; company_id: string }>(
          `SELECT id, company_id FROM ${table(this.ctx)}
           WHERE company_id = $1 AND next_sync_ms <= $2
           ORDER BY next_sync_ms ASC LIMIT 25`,
          [companyId, now],
        )
      : await this.ctx.db.query<{ id: string; company_id: string }>(
          `SELECT id, company_id FROM ${table(this.ctx)}
           WHERE next_sync_ms <= $1
           ORDER BY next_sync_ms ASC LIMIT 25`,
          [now],
        );

    const results = [];
    for (const row of rows) {
      results.push(await this.syncSource(row.company_id, row.id));
    }
    return results;
  }
}
