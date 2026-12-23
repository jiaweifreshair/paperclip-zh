import { heartbeatRuns, type Db } from "@paperclipai/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { agentRunWritesRevoked } from "../agent-run-cancellation.js";
import { HttpError } from "../errors.js";
import { listPlans } from "./business-flows.js";

const id = z.string().uuid();
const code = z.string().regex(/^[A-T]\d{2}$/);
const step = z.strictObject({
  code, agentId: id, at: z.string().datetime(),
  kind: z.enum(["checked", "draft", "review", "need", "confirmed", "evidence"]),
  runId: id.optional(), incoming: id.optional(),
});
const item = z.strictObject({
  id, planId: id, scene: z.string().regex(/^[a-z][a-z-]{0,39}$/),
  preflight: z.boolean(), state: z.enum(["processing", "need", "review", "done", "failed"]),
  updated: z.string().datetime(), code: code.optional(), agentId: id.optional(), activeRunId: id.optional(),
  activeIncoming: id.optional(),
  approval: z.enum(["submitting", "pending", "rejected", "blocked", "approved", "cancelled"]).optional(),
  delivery: z.enum(["accept", "return"]).optional(),
  steps: z.array(step).max(250),
});
const projection = z.strictObject({
  companyId: id, version: z.string().regex(/^[a-f0-9]{64}$/), items: z.array(item).max(164),
});
type Plan = Pick<Awaited<ReturnType<typeof listPlans>>["plans"][number], "id" | "version" | "scene" | "steps">;
type Run = { id: string; agentId: string; status: string; resultJson?: Record<string, unknown> | null };

// Keep historical receipts distinct from the one run a live indicator may
// animate. Never infer a transfer from adjacency or a plan's expected order.
export function verifiedActivity(
  data: z.infer<typeof projection>, plans: Plan[], runs: Run[],
) {
  const receipts = new Map(runs.map(r => [r.id, r]));
  const positions = new Map(plans.filter(p => p.version === data.version).map(p => [p.id, {
    scene: p.scene, agents: new Map(p.steps.map(s => [s.code, s.agentId])),
  }]));
  const items = [];
  for (const { planId, activeRunId, activeIncoming, ...entry } of data.items) {
    const plan = positions.get(planId);
    if (!plan || plan.scene !== entry.scene) continue;
    if (entry.state === "done" ? entry.code || entry.agentId :
        !entry.code || !entry.agentId || plan.agents.get(entry.code) !== entry.agentId) continue;
    const seen = new Set<string>();
    const valid = entry.steps.every((s, index) => {
      if (plan.agents.get(s.code) !== s.agentId || entry.preflight !== (s.kind === "evidence")) return false;
      if (s.kind === "confirmed") return !s.runId && !s.incoming;
      if (!s.runId || seen.has(s.runId)) return false;
      seen.add(s.runId);
      const run = receipts.get(s.runId);
      if (run?.agentId !== s.agentId || run.status !== "succeeded") return false;
      const previous = entry.steps[index - 1];
      return !s.incoming || (entry.preflight && previous?.runId === s.incoming && previous.agentId !== s.agentId);
    });
    if (!valid) continue;
    const active = activeRunId && receipts.get(activeRunId);
    const confirmed = entry.state === "processing" && active && active.agentId === entry.agentId &&
      active.status === "running" && !agentRunWritesRevoked(active);
    if (!activeRunId || !confirmed || seen.has(activeRunId)) {
      items.push(entry);
      continue;
    }
    const upstream = entry.steps.at(-1);
    const received = entry.preflight && activeIncoming && upstream?.runId === activeIncoming &&
      upstream.agentId !== entry.agentId;
    items.push({ ...entry, activeRunId, ...(received ? { activeIncoming } : {}) });
  }
  return { companyId: data.companyId, asOf: new Date().toISOString(), items };
}

export async function readBusinessActivity(db: Db, companyId: string, input: unknown) {
  const parsed = projection.safeParse(input);
  if (!parsed.success || parsed.data.companyId !== companyId)
    throw new HttpError(502, "组织协作回执无法核对");
  const { data } = parsed;
  const runIds = new Set<string>();
  for (const entry of data.items) {
    if (entry.activeRunId) runIds.add(entry.activeRunId);
    for (const s of entry.steps) if (s.runId) runIds.add(s.runId);
  }
  const [{ plans }, runs] = await Promise.all([
    listPlans(db, companyId),
    runIds.size ? db.select({
      id: heartbeatRuns.id, agentId: heartbeatRuns.agentId, status: heartbeatRuns.status,
      resultJson: sql<Record<string, unknown> | null>`case when ${heartbeatRuns.status} = 'running' then ${heartbeatRuns.resultJson} end`,
    }).from(heartbeatRuns).where(and(eq(heartbeatRuns.companyId, companyId), inArray(heartbeatRuns.id, [...runIds]))) : [],
  ]);
  return verifiedActivity(data, plans, runs);
}
