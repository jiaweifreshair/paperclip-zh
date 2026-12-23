import type { PluginContext } from "@paperclipai/plugin-sdk";

/**
 * Stage 6: Tenant-isolated persistent event stream for client state sync & notifications.
 */

export type CompanyEventRow = {
  seq: number;
  companyId: string;
  eventType: string;
  entityType: string;
  entityId: string;
  payload: Record<string, unknown>;
  createdAt: string;
};

function tbl(ctx: PluginContext): string {
  return `${ctx.db.namespace}.company_events`;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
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

export class CompanyEventStream {
  constructor(private readonly ctx: PluginContext) {}

  async emit(
    companyId: string,
    eventType: string,
    entityType: string,
    entityId: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await this.ctx.db.execute(
      `INSERT INTO ${tbl(this.ctx)} (company_id, event_type, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [companyId, eventType, entityType, entityId, JSON.stringify(payload)],
    );
  }

  async poll(
    companyId: string,
    afterSeq = 0,
    limit = 50,
  ): Promise<{ events: CompanyEventRow[]; nextSeq: number }> {
    const safeLimit = clampInt(limit, 50, 1, 200);
    const safeAfter = clampInt(afterSeq, 0, 0, Number.MAX_SAFE_INTEGER);
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT seq, company_id, event_type, entity_type, entity_id, payload, created_at
       FROM ${tbl(this.ctx)}
       WHERE company_id = $1 AND seq > $2
       ORDER BY seq ASC LIMIT $3`,
      [companyId, safeAfter, safeLimit],
    );
    const events: CompanyEventRow[] = rows.map((r) => ({
      seq: Number(r.seq),
      companyId: String(r.company_id),
      eventType: String(r.event_type),
      entityType: String(r.entity_type),
      entityId: String(r.entity_id),
      payload: asJson<Record<string, unknown>>(r.payload, {}),
      createdAt: String(r.created_at ?? ""),
    }));
    const nextSeq = events.length > 0 ? events[events.length - 1]!.seq : safeAfter;
    return { events, nextSeq };
  }
}
