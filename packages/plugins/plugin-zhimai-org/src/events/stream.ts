import type { PluginContext } from "@paperclipai/plugin-sdk";

/**
 * Stage 6: Tenant-isolated persistent event stream + real-time Paperclip bus bridge.
 *
 * Every emitted event is:
 * 1. Persisted in company-scoped PG `company_events` with sequential cursor (`afterSeq`)
 *    so offline clients catch up reliably.
 * 2. Broadcast in real time as a content-free company-scoped signal onto Paperclip's
 *    native `ctx.events.emit` domain bus and `ctx.streams.emit("org-events:<companyId>", ...)`
 *    channel (company-keyed so multi-tenant worker channel maps never collide).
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

const MAX_OPEN_STREAM_CHANNELS = 512;

export class CompanyEventStream {
  private readonly openedChannels = new Set<string>();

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

    // Emit strictly content-free routing metadata over live push channels (never forward
    // raw Feishu error messages or free-text details over SSE/WS broadcasts).
    const liveSignal = {
      companyId,
      eventType,
      entityType,
      entityId,
      occurredAt: new Date().toISOString(),
    };

    // Bridge onto Paperclip's native domain event bus (`plugin.zhimai.plugin-org.<eventType>`).
    if (typeof this.ctx.events?.emit === "function") {
      try {
        await this.ctx.events.emit(eventType, companyId, liveSignal);
      } catch {
        // Best-effort live push: durable PG event is already committed.
      }
    }

    // Bridge onto Paperclip's live plugin stream channel (company-keyed channel name avoids
    // single-worker `channelCompanyMap` cross-tenant overwrites in `worker-rpc-host.ts`).
    if (typeof this.ctx.streams?.emit === "function") {
      try {
        const channel = `org-events:${companyId}`;
        if (!this.openedChannels.has(channel) && typeof this.ctx.streams.open === "function") {
          if (this.openedChannels.size >= MAX_OPEN_STREAM_CHANNELS) {
            const oldest = this.openedChannels.values().next().value;
            if (oldest) this.openedChannels.delete(oldest);
          }
          this.ctx.streams.open(channel, companyId);
          this.openedChannels.add(channel);
        }
        this.ctx.streams.emit(channel, liveSignal);
      } catch {
        // Best-effort live stream notification.
      }
    }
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
