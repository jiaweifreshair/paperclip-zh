import type { Agent, CompactIssue } from "@paperclipai/shared";
import type { LiveRunForIssue } from "../api/heartbeats";

export interface FlowStep {
  code: string;
  name: string;
  role: string;
  roleName: string;
  agentId: string;
  skill: string;
  mode: "draft" | "compute" | "gate";
  review: boolean;
  input: string;
  output: string;
  check: string;
}
export interface BusinessPlan {
  id: string;
  name: string;
  scene: string;
  detail: string;
  steps: FlowStep[];
  rev: number;
  version: string;
  enabled: boolean;
  requireSource: boolean;
  blocked: string[];
  updatedAt: string;
}
export type Registry = { companyId: string; plans: BusinessPlan[] };
export interface Receipt {
  agentId: string;
  code: string;
  kind: "checked" | "draft" | "review" | "need" | "confirmed" | "evidence";
  at: string;
  runId?: string;
  incoming?: string;
}
export interface WorkCase {
  id: string;
  scene: string;
  preflight: boolean;
  state: "processing" | "need" | "review" | "done" | "failed";
  updated: string;
  code?: string;
  agentId?: string;
  activeRunId?: string;
  activeIncoming?: string;
  approval?: "pending" | "submitting" | "rejected" | "blocked" | "approved" | "cancelled";
  delivery?: "accept" | "return";
  steps: Receipt[];
}
export type WorkSnapshot = { companyId: string; asOf: string; items: WorkCase[] };
export type Seat = Pick<FlowStep, "agentId" | "role" | "roleName"> & {
  working: boolean;
  waiting: boolean;
  agent: Agent;
  run?: LiveRunForIssue;
};
export interface TrailStep extends Receipt {
  step: FlowStep;
  from?: FlowStep;
}
export interface SceneRecord {
  plan: BusinessPlan;
  item: WorkCase;
  current?: FlowStep;
  trail: TrailStep[];
}

const roleOrder = ["ops", "risk", "finance", "product", "creative", "live", "media", "care", "logistics"];

export function seatsFor(companyId: string, plans: BusinessPlan[], agents: Agent[], runs: LiveRunForIssue[], live: boolean) {
  const people = new Map(agents.filter(a => a.companyId === companyId && a.status !== "terminated").map(a => [a.id, a]));
  const running = new Map(runs.filter(r => r.status === "running" && !r.finishedAt).map(r => [r.agentId, r]));
  const seats = new Map<string, Seat>();
  for (const { steps } of plans) {
    for (const { role, roleName, agentId } of steps) {
      const agent = people.get(agentId);
      if (!agent || seats.has(agentId)) continue;
      const run = live && !["paused", "pending_approval", "error"].includes(agent.status) ? running.get(agentId) : undefined;
      seats.set(agentId, { role, roleName, agentId, agent, run, working: !!run, waiting: false });
    }
  }
  return [...seats.values()].sort((a, b) => roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role));
}

// A workflow definition describes possible handoffs. Only a matching, earlier
// run from this same case is evidence that a different seat received work.
export function recordsFor(plans: BusinessPlan[], items: WorkCase[]): SceneRecord[] {
  const scenes = new Map(plans.map(plan => [plan.scene, {
    plan, steps: new Map(plan.steps.map(step => [step.code, step])),
  }]));
  const records: SceneRecord[] = [];
  for (const item of items) {
    const scene = scenes.get(item.scene);
    if (!scene) continue;
    const current = item.code ? scene.steps.get(item.code) : undefined;
    if (item.state !== "done" && (!current || current.agentId !== item.agentId)) continue;
    const trail: TrailStep[] = [];
    const seen = new Map<string, FlowStep>();
    for (const receipt of item.steps) {
      const step = scene.steps.get(receipt.code);
      if (!step || receipt.agentId !== step.agentId || (receipt.runId && seen.has(receipt.runId))) continue;
      const prior = receipt.incoming && seen.get(receipt.incoming);
      const from = prior && prior.agentId !== step.agentId ? prior : undefined;
      trail.push({ ...receipt, step, from });
      if (receipt.runId) seen.set(receipt.runId, step);
    }
    records.push({ plan: scene.plan, item, current, trail });
  }
  return records.sort((a, b) => b.item.updated.localeCompare(a.item.updated));
}

// Only the recipient can acknowledge the immediately preceding release.
export function currentHandoff({ item, current, trail }: SceneRecord) {
  if (!item.preflight || item.state !== "processing" || !item.activeRunId ||
      !item.activeIncoming || !current || current.agentId !== item.agentId) return;
  const last = trail.at(-1);
  return last?.kind === "evidence" && last.runId === item.activeIncoming &&
    last.agentId !== current.agentId && last.runId !== item.activeRunId ? last.step : undefined;
}

export function caseStatus(item: WorkCase) {
  if (item.state === "need") return "待补资料";
  if (item.state === "failed") return "执行异常";
  if (item.state === "processing") return item.activeRunId ? "执行中" : "处理中";
  if (item.state === "review") {
    if (item.approval === "pending" || item.approval === "submitting") return "待审批";
    if (item.approval === "blocked") return "审批暂停";
    if (item.approval === "rejected") return "已退回";
    return "待核验";
  }
  if (item.preflight) return "会审完成";
  if (item.delivery === "accept") return "已验收";
  if (item.delivery === "return") return "已退回";
  return "执行结束";
}

export function describeSeats(seats: Seat[], records: SceneRecord[], issues: CompactIssue[], connected: boolean) {
  const current = new Map<string, SceneRecord>();
  const issueById = new Map(issues.map(i => [i.id, i]));
  const recent = new Map<string, { record: SceneRecord; step: TrailStep }>();
  for (const row of records) {
    const id = row.current?.agentId;
    if (id && row.item.state !== "done" && (!current.has(id) || row.item.activeRunId)) current.set(id, row);
    for (const step of row.trail) {
      if (step.at > (recent.get(step.agentId)?.step.at ?? "")) recent.set(step.agentId, { record: row, step });
    }
  }
  const open = new Map<string, CompactIssue>();
  const rank = ["in_progress", "in_review", "blocked", "todo"];
  const taskLabel: Partial<Record<CompactIssue["status"], string>> = {
    in_progress: "任务进行中", in_review: "待审核", blocked: "受阻", todo: "待处理",
  };
  for (const issue of issues) {
    const id = issue.assigneeAgentId;
    if (!id || !rank.includes(issue.status)) continue;
    const old = open.get(id);
    if (!old || rank.indexOf(issue.status) < rank.indexOf(old.status)) open.set(id, issue);
  }
  return seats.map(seat => {
    const record = current.get(seat.agentId);
    const last = recent.get(seat.agentId);
    const issue = open.get(seat.agentId);
    const unavailable = seat.agent.status === "paused" ? "已暂停" : seat.agent.status === "error" ? "执行异常" : seat.agent.status === "pending_approval" ? "待批准" : undefined;
    const working = connected && !unavailable && (seat.working || !!record?.item.activeRunId);
    const waiting = !working && !unavailable && (!!record && ["review", "need"].includes(record.item.state));
    const status = unavailable ?? (working ? "执行中"
      : record ? (!connected && record.item.activeRunId ? "待同步" : caseStatus(record.item))
      : issue ? (taskLabel[issue.status] ?? "待处理")
      : connected ? "就绪" : "待同步");
    const activeTask = working && seat.run?.issueId ? issueById.get(seat.run.issueId) : undefined;
    const detail = working && record?.item.activeRunId && record.current
      ? record.current.code + " " + record.current.name
      : activeTask?.title ?? (working ? "神经元运行中"
      : record?.current?.name ?? issue?.title ?? (last ? "最近 · " + last.record.plan.name : "暂无工作记录"));
    return { ...seat, working, waiting, status, detail, record, last, issue: activeTask ?? issue };
  });
}
export type Colleague = ReturnType<typeof describeSeats>[number];
