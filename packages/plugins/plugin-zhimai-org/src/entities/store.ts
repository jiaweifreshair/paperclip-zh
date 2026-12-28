import { randomUUID } from "node:crypto";
import type { PluginContext } from "@paperclipai/plugin-sdk";
import { parseStructuredText } from "../flows/calculators.js";

/**
 * Stage 4: Structured 4D Business Data Model (customer / order / product / session).
 *
 * Security invariants:
 * - Entities inherit `grants` from their originating Feishu source and fail CLOSED
 *   when `grants.length > 0` unless caller is an admin or holds an authorized `roleKey`.
 * - Revoking a Feishu source (403/404) immediately deletes its indexed entities so
 *   revoked data can never leak through `zhimai_entity_lookup` or `zhimai_flow_start`.
 */

export type BusinessEntityType = "customer" | "order" | "product" | "session";

export type EntityRefs = Partial<Record<BusinessEntityType, string>>;

export type EntityAuthContext = {
  roleKey?: string;
  roleKeys?: string[];
  isAdmin?: boolean;
};

export type BusinessEntityRow = {
  id: string;
  companyId: string;
  entityType: BusinessEntityType;
  entityCode: string;
  displayName: string;
  attributes: Record<string, string>;
  grants: string[];
  sourceId: string | null;
  sourceRev: number;
  validUntilMs: number;
  updatedAt: string;
};

const VALID_TYPES = new Set<BusinessEntityType>(["customer", "order", "product", "session"]);

const ENTITY_CODE_FIELD_HINTS: Array<{ type: BusinessEntityType; keys: string[] }> = [
  { type: "customer", keys: ["客户编号", "客户ID", "客户", "主体编号"] },
  { type: "order", keys: ["订单号", "订单编号", "关联包裹", "原单号"] },
  { type: "product", keys: ["商品编号", "SKU", "商品ID", "商品"] },
  { type: "session", keys: ["场次编号", "场次ID", "直播场次", "时段"] },
];

function tbl(ctx: PluginContext): string {
  return `${ctx.db.namespace}.business_entities`;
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

function mapRow(r: Record<string, unknown>): BusinessEntityRow {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    entityType: String(r.entity_type) as BusinessEntityType,
    entityCode: String(r.entity_code),
    displayName: String(r.display_name ?? ""),
    attributes: asJson<Record<string, string>>(r.attributes, {}),
    grants: asJson<string[]>(r.grants, []),
    sourceId: r.source_id ? String(r.source_id) : null,
    sourceRev: Number(r.source_rev ?? 1),
    validUntilMs: Number(r.valid_until_ms ?? 0),
    updatedAt: String(r.updated_at ?? ""),
  };
}

export class BusinessEntityStore {
  private readonly now: () => number;

  constructor(
    private readonly ctx: PluginContext,
    deps: { now?: () => number } = {},
  ) {
    this.now = deps.now ?? (() => Date.now());
  }

  async upsert(
    companyId: string,
    input: {
      entityType: BusinessEntityType;
      entityCode: string;
      displayName?: string;
      attributes: Record<string, string>;
      grants?: string[];
      sourceId?: string | null;
      sourceRev?: number;
      validUntilMs?: number;
      manual?: boolean;
    },
  ): Promise<BusinessEntityRow | null> {
    if (!VALID_TYPES.has(input.entityType)) {
      throw new Error(`Invalid entityType: ${String(input.entityType)}`);
    }
    const entityCode = input.entityCode.trim();
    if (!entityCode || entityCode.length > 120) {
      throw new Error("entityCode must be 1..120 characters");
    }
    const id = randomUUID();
    const sourceRev = Number(input.sourceRev ?? 1);
    const validUntilMs = Number(input.validUntilMs ?? 0);
    const grants = [...new Set((input.grants ?? []).map((g) => g.trim()).filter(Boolean))];

    // Saving a copy must not transfer ownership of an existing business code
    // or allow an older concurrent save to overwrite a newer revision.
    const written = await this.ctx.db.execute(
      `INSERT INTO ${tbl(this.ctx)}
       (id, company_id, entity_type, entity_code, display_name, attributes, grants, source_id, source_rev, valid_until_ms)
       SELECT $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10
       ${input.manual ? `WHERE EXISTS (SELECT 1 FROM ${this.ctx.db.namespace}.feishu_sources
         WHERE company_id = $2 AND id = $8 AND rev = $9 AND source_type = 'manual')` : ""}
       ON CONFLICT (company_id, entity_type, entity_code) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         attributes = EXCLUDED.attributes,
         grants = EXCLUDED.grants,
         source_id = EXCLUDED.source_id,
         source_rev = EXCLUDED.source_rev,
         valid_until_ms = EXCLUDED.valid_until_ms,
         updated_at = now()
       ${input.manual ? "WHERE business_entities.source_id = EXCLUDED.source_id AND business_entities.source_rev <= EXCLUDED.source_rev" : ""}`,
      [
        id,
        companyId,
        input.entityType,
        entityCode,
        input.displayName?.trim() || entityCode,
        JSON.stringify(input.attributes),
        JSON.stringify(grants),
        input.sourceId ?? null,
        sourceRev,
        validUntilMs,
      ],
    );

    if (written.rowCount === 0) return null;
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${tbl(this.ctx)} WHERE company_id = $1 AND entity_type = $2 AND entity_code = $3`,
      [companyId, input.entityType, entityCode],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  /** Remove all indexed business entities originating from a revoked Feishu source. */
  async revokeBySource(companyId: string, sourceId: string): Promise<number> {
    const res = await this.ctx.db.execute(
      `DELETE FROM ${tbl(this.ctx)} WHERE company_id = $1 AND source_id = $2`,
      [companyId, sourceId],
    );
    return res.rowCount;
  }

  /** Immediately propagate narrowed/updated Feishu source grants to indexed business entities. */
  async updateGrantsBySource(
    companyId: string,
    sourceId: string,
    grants: string[],
  ): Promise<number> {
    const cleanGrants = [...new Set(grants.map((g) => g.trim()).filter(Boolean))];
    const res = await this.ctx.db.execute(
      `UPDATE ${tbl(this.ctx)}
       SET grants = $1::jsonb, updated_at = now()
       WHERE company_id = $2 AND source_id = $3`,
      [JSON.stringify(cleanGrants), companyId, sourceId],
    );
    return res.rowCount;
  }

  /**
   * Automatically extract & index structured customer/order/product/session entities
   * from a synced Feishu source body, propagating source `grants` and safely skipping
   * free-text values longer than 120 characters instead of poisoning sync backoff.
   */
  async indexFromFeishuBody(
    companyId: string,
    sourceId: string,
    sourceRev: number,
    validUntilMs: number,
    body: string,
    grants: string[] = [],
    options: { manual?: boolean } = {},
  ): Promise<BusinessEntityRow[]> {
    const indexed: BusinessEntityRow[] = [];
    const blocks = body
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

    for (const block of blocks) {
      const attrs = parseStructuredText(block);
      if (Object.keys(attrs).length === 0) continue;
      for (const { type, keys } of ENTITY_CODE_FIELD_HINTS) {
        const hitKey = keys.find((k) => attrs[k]);
        if (!hitKey) continue;
        const candidateCode = attrs[hitKey]!.trim();
        if (!candidateCode || candidateCode.length > 120) continue;
        const row = await this.upsert(companyId, {
          entityType: type,
          entityCode: candidateCode,
          displayName: (attrs["名称"] ?? candidateCode).slice(0, 120),
          attributes: attrs,
          grants,
          sourceId,
          sourceRev,
          validUntilMs,
          manual: options.manual,
        });
        if (row) indexed.push(row);
      }
    }
    // Prune entities previously extracted from this Feishu source that were removed in `sourceRev`.
    await this.ctx.db.execute(
      `DELETE FROM ${tbl(this.ctx)}
       WHERE company_id = $1 AND source_id = $2 AND source_rev < $3`,
      [companyId, sourceId, sourceRev],
    );
    return indexed;
  }

  async lookup(
    companyId: string,
    refs: EntityRefs,
    auth?: EntityAuthContext,
  ): Promise<{
    entities: BusinessEntityRow[];
    mergedAttributes: Record<string, string>;
    sourceRevs: Record<string, number>;
    sourceIds: Record<string, number>;
  }> {
    const entities: BusinessEntityRow[] = [];
    const mergedAttributes: Record<string, string> = {};
    const sourceRevs: Record<string, number> = {};
    const sourceIds: Record<string, number> = {};
    const now = this.now();
    const callerRoles = new Set<string>(
      [...(auth?.roleKeys ?? []), ...(auth?.roleKey ? [auth.roleKey] : [])]
        .map((r) => r.trim())
        .filter(Boolean),
    );

    for (const type of ["customer", "product", "session", "order"] as const) {
      const code = refs[type]?.trim();
      if (!code) continue;
      const rows = await this.ctx.db.query<Record<string, unknown>>(
        `SELECT * FROM ${tbl(this.ctx)} WHERE company_id = $1 AND entity_type = $2 AND entity_code = $3`,
        [companyId, type, code],
      );
      if (!rows[0]) continue;
      const entity = mapRow(rows[0]);
      if (entity.grants.length > 0 && !auth?.isAdmin) {
        if (!entity.grants.some((g) => callerRoles.has(g))) {
          throw new Error(
            `Not authorized to access restricted business entity ${type}:${code}`,
          );
        }
      }
      if (entity.sourceId && entity.validUntilMs <= now) {
        throw new Error(
          `Business entity ${type}:${code} data lease expired (rev ${entity.sourceRev}); refresh Feishu source first.`,
        );
      }
      // The source revision is authoritative even if indexing was interrupted
      // or this lookup raced a narrower grant, revocation or review request.
      if (entity.sourceId) {
        const [source] = await this.ctx.db.query<Record<string, unknown>>(
          `SELECT rev, review_required, lease_until_ms, grants FROM ${this.ctx.db.namespace}.feishu_sources
           WHERE company_id = $1 AND id = $2`,
          [companyId, entity.sourceId],
        );
        if (!source || source.review_required || Number(source.rev) !== entity.sourceRev
          || !(Number(source.lease_until_ms) > now)) {
          throw new Error(`Business entity ${type}:${code} references an unavailable source revision.`);
        }
        const grants = asJson<string[]>(source.grants, []);
        if (!auth?.isAdmin && grants.length && !grants.some((g) => callerRoles.has(g))) {
          throw new Error(`Not authorized to access restricted business entity ${type}:${code}`);
        }
      }
      if (!entity.sourceId && entity.validUntilMs > 0 && entity.validUntilMs <= now) {
        throw new Error(
          `Business entity ${type}:${code} data lease expired (rev ${entity.sourceRev}); refresh source first.`,
        );
      }
      entities.push(entity);
      sourceRevs[`${type}:${code}`] = entity.sourceRev;
      if (entity.sourceId) {
        sourceIds[entity.sourceId] = entity.sourceRev;
      }
      for (const [k, v] of Object.entries(entity.attributes)) {
        mergedAttributes[k] = v;
      }
    }

    return { entities, mergedAttributes, sourceRevs, sourceIds };
  }
}
