import { collaborationBrief } from "@paperclipai/shared/collaboration-brief";

// Metrics count distinct cases and run ids. A return adds a round, never another task.
export const isDelivered = (t) => t.phase === "accepted" || t.phase === "closed";
export const executions = (t) => t.trace.filter((r) => r.runId);
const uniq = (ids) => new Set(ids.filter(Boolean)).size;
export function summarize(tasks) {
  const runs = tasks.flatMap(executions);
  const delivered = tasks.filter(isDelivered);
  return {
    tasks: tasks.length,
    merchants: uniq(tasks.map((t) => t.merchantId)),
    agents: uniq(runs.map((r) => r.id)),
    runs: uniq(runs.map((r) => r.runId)),
    delivered: delivered.length,
    pending: tasks.length - delivered.length,
    returned: tasks.filter((t) => t.round > 1).length,
    first: delivered.filter((t) => t.round === 1).length,
  };
}

function salesMatch(goal, receipt, note) {
  const prev = goal.match(/(?:上期|同期|上周|\bprevious(?: period)?\s*:?)\s*(\d+)\s*(?:件|units?\b)/i);
  const curr = goal.match(/(?:本期|本周|\bcurrent(?: period)?\s*:?)\s*(\d+)\s*(?:件|units?\b)/i);
  if (!prev || !curr || !Number(prev[1])) return false;
  const diff = Number(curr[1]) - Number(prev[1]);
  if (!diff) return /持平|unchanged/i.test(note);
  const match = note.match(/(增长|下降|up|down)\s*([0-9.]+)%/i);
  if (!match || /增长|up/i.test(match[1]) !== diff > 0) return false;
  const precision = receipt.precision;
  return (
    Number.isInteger(precision) &&
    precision >= 0 &&
    precision <= 4 &&
    match[2] === ((Math.abs(diff) * 100) / Number(prev[1])).toFixed(precision)
  );
}

// Historical records may predate versioned receipts. Never attest to a missing one.
export function deliveryChecks(task) {
  const entries = task.trace.filter((t) => t.round === task.round);
  const runs = entries.filter((r) => r.runId);
  const results = [];
  if (task.phase === "queued" || task.phase === "running") return ["等待本轮交付"];
  if (
    runs.length !== task.expectedRuns ||
    uniq(runs.map((r) => r.id)) !== task.expectedRuns ||
    uniq(runs.map((r) => r.runId)) !== runs.length ||
    runs.some((r) => !r.receipt?.version || !r.note?.trim())
  ) {
    results.push("岗位回执不完整");
  }
  if (runs.filter((r) => r.label === "汇总交付" && r.note?.trim()).length !== 1) results.push("缺少唯一汇总");
  const final = runs.find((r) => r.label === "汇总交付");
  if (final?.note && task.title) {
    const { channel, subject } = collaborationBrief(task.title);
    if (subject && !final.note.includes(subject)) results.push("请核对拍摄商品");
    if (final.receipt?.tool === "summary" && (
      (channel === "商品卡" && /直播|进房/.test(final.note)) ||
      (channel === "直播间" && final.note.includes("商品卡"))
    )) results.push("请核对销售渠道");
  }
  const sales = runs.filter((r) => ["comparison", "audit", "summary"].includes(r.receipt?.tool));
  if (sales.some((r) => !salesMatch(task.title, r.receipt, r.note || ""))) results.push("销量复算不一致");
  if (task.phase === "accepted") {
    const approved = entries.findIndex((r) => r.label === "验收通过" && r.note?.trim());
    if (approved < 0 || !task.memory) results.push("验收依据不完整");
    if (
      task.participants.mode === "decision" &&
      task.participants.reviewers.length &&
      !entries.some((r, i) => i < approved && r.label === "复核通过" && r.note?.trim())
    )
      results.push("缺少复核记录");
  }
  return results;
}
