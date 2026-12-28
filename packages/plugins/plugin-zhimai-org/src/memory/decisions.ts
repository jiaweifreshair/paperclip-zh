import { randomUUID } from "node:crypto";
import type { PluginContext, PluginDatabaseWrite } from "@paperclipai/plugin-sdk";
import type { EntityRefs } from "../entities/store.js";

/**
 * Stage 5: Organizational decision memory & self-evolving experience store.
 *
 * Captures verified, accepted delivery conclusions and rationales so future runs
 * and AI colleagues recall proven company decisions scoped by company, scene, and entities.
 */

export type DecisionMemoryRow = {
  id: string;
  companyId: string;
  scene: string;
  caseId: string | null;
  roleKey: string;
  entityRefs: EntityRefs;
  summary: string;
  rationale: string;
  sourceRevs: Record<string, number>;
  status: "active" | "superseded";
  createdAt: string;
};

function tbl(ctx: PluginContext): string {
  return `${ctx.db.namespace}.decision_memories`;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function escapeIlike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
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

function mapRow(r: Record<string, unknown>): DecisionMemoryRow {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    scene: String(r.scene),
    caseId: r.case_id ? String(r.case_id) : null,
    roleKey: String(r.role_key ?? "org"),
    entityRefs: asJson<EntityRefs>(r.entity_refs, {}),
    summary: String(r.summary ?? ""),
    rationale: String(r.rationale ?? ""),
    sourceRevs: asJson<Record<string, number>>(r.source_revs, {}),
    status: String(r.status ?? "active") as "active" | "superseded",
    createdAt: String(r.created_at ?? ""),
  };
}

type DecisionMemoryInput = {
  id?: string;
  scene: string;
  caseId?: string | null;
  roleKey?: string;
  entityRefs?: EntityRefs;
  summary: string;
  rationale?: string;
  sourceRevs?: Record<string, number>;
};

export class DecisionMemoryStore {
  constructor(private readonly ctx: PluginContext) {}

  async record(companyId: string, input: DecisionMemoryInput): Promise<DecisionMemoryRow> {
    const { write, row } = this.prepareRecord(companyId, input);
    await this.ctx.db.execute(write.sql, write.params);
    return row;
  }

  prepareRecord(
    companyId: string,
    input: DecisionMemoryInput,
  ): { write: PluginDatabaseWrite; row: DecisionMemoryRow } {
    const id = input.id?.trim() || randomUUID();
    const row: DecisionMemoryRow = {
      id,
      companyId,
      scene: input.scene,
      caseId: input.caseId ?? null,
      roleKey: input.roleKey ?? "org",
      entityRefs: input.entityRefs ?? {},
      summary: input.summary.trim(),
      rationale: (input.rationale ?? "").trim(),
      sourceRevs: input.sourceRevs ?? {},
      status: "active",
      createdAt: new Date().toISOString(),
    };
    return {
      row,
      write: {
        sql: `INSERT INTO ${tbl(this.ctx)}
              (id, company_id, scene, case_id, role_key, entity_refs, summary, rationale, source_revs, status)
              VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::jsonb, 'active')`,
        params: [
          id, companyId, row.scene, row.caseId, row.roleKey, JSON.stringify(row.entityRefs),
          row.summary, row.rationale, JSON.stringify(row.sourceRevs),
        ],
      },
    };
  }

  async recall(
    companyId: string,
    filter: { scene?: string; query?: string; roleKey?: string; limit?: number } = {},
  ): Promise<DecisionMemoryRow[]> {
    const limit = clampInt(filter.limit, 20, 1, 100);
    const clauses = ["company_id = $1", "status = 'active'"];
    const params: unknown[] = [companyId];

    if (filter.scene?.trim()) {
      params.push(filter.scene.trim());
      clauses.push(`scene = $${params.length}`);
    }
    if (filter.roleKey?.trim()) {
      params.push(filter.roleKey.trim());
      clauses.push(`role_key = $${params.length}`);
    }
    if (filter.query?.trim()) {
      params.push(`%${escapeIlike(filter.query.trim())}%`);
      const p = `$${params.length}`;
      clauses.push(
        `(summary ILIKE ${p} ESCAPE '\\' OR rationale ILIKE ${p} ESCAPE '\\' OR entity_refs::text ILIKE ${p} ESCAPE '\\')`,
      );
    }
    params.push(limit);

    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${tbl(this.ctx)}
       WHERE ${clauses.join(" AND ")}
       ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
    return rows.map(mapRow);
  }

  /** Supersede all decision memories derived from a revoked Feishu knowledge source. */
  async revokeBySource(companyId: string, sourceId: string, beforeRev?: number): Promise<number> {
    const cleanSource = sourceId.trim();
    if (!cleanSource) return 0;
    const res = await this.ctx.db.execute(
      `UPDATE ${tbl(this.ctx)}
       SET status = 'superseded'
       WHERE company_id = $1 AND status = 'active' AND source_revs ? $2
         ${beforeRev === undefined ? "" : "AND (source_revs ->> $2::text)::integer < $3"}`,
      beforeRev === undefined ? [companyId, cleanSource] : [companyId, cleanSource, beforeRev],
    );
    return res.rowCount;
  }

  async supersede(companyId: string, memoryId: string): Promise<boolean> {
    const res = await this.ctx.db.execute(
      `UPDATE ${tbl(this.ctx)}
       SET status = 'superseded'
       WHERE company_id = $1 AND id = $2 AND status = 'active'`,
      [companyId, memoryId.trim()],
    );
    return res.rowCount > 0;
  }
}
