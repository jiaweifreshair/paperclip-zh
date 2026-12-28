import { expect, it } from "vitest";
import { summarize, deliveryChecks } from "./task-metrics";

function sample() {
  return {
    phase: "accepted",
    title: "上期 20 件，本期 25 件",
    round: 2,
    memory: "复算通过",
    merchantId: "a",
    expectedRuns: 1,
    participants: { mode: "decision", reviewers: ["review"] },
    trace: [
      { round: 1, runId: "old", id: "operator", note: "旧交付" },
      {
        round: 2,
        runId: "new",
        id: "operator",
        label: "汇总交付",
        note: "增长25.00%",
        receipt: { version: "v1", precision: 2, tool: "summary" },
      },
      { round: 2, label: "复核通过", note: "已复算" },
      { round: 2, label: "验收通过", note: "确认" },
    ],
  };
}
it("separates the number of tasks, merchants, agents and executions including returns", () => {
  const t = sample();
  expect(summarize([t, { merchantId: "a", round: 1, phase: "queued", trace: [] }])).toEqual({
    tasks: 2,
    merchants: 1,
    agents: 1,
    runs: 2,
    delivered: 1,
    pending: 1,
    first: 0,
    returned: 1,
  });
});
it("limits checks to the latest round and recomputes sales from source values", () => {
  const t = sample();
  expect(deliveryChecks(t)).toEqual([]);
  t.trace[1].note = "下降25.00%";
  expect(deliveryChecks(t)).toContain("销量复算不一致");
  t.title = "Previous 25 units, current 20 units";
  t.trace[1].note = "Sales are down 20.00%";
  expect(deliveryChecks(t)).toEqual([]);
  t.trace[1].note = "Sales are down 10.00%";
  expect(deliveryChecks(t)).toContain("销量复算不一致");
});
it("never treats missing receipts, participants or proof as verified", () => {
  const t = sample();
  t.memory = null;
  t.expectedRuns = 2;
  t.trace.splice(2, 1);
  expect(deliveryChecks(t)).toEqual(["岗位回执不完整", "验收依据不完整", "缺少复核记录"]);
  t.phase = "queued";
  expect(deliveryChecks(t)).toEqual(["等待本轮交付"]);
});
it("does not grade creative text as a sales comparison", () => {
  const t = sample();
  t.trace[1].receipt.tool = "none";
  t.trace[1].note = "一条开场白";
  expect(deliveryChecks(t)).toEqual([]);
  delete t.trace[1].receipt.version;
  expect(deliveryChecks(t)).toEqual(["岗位回执不完整"]);
});

it("flags a missing product or swapped channel on this round only", () => {
  const task = sample();
  const final = task.trace[1];
  final.receipt.tool = "none";
  task.title = "请为旅行水壶写一句短视频开场白和一条具体拍摄动作。";
  final.note = "开场：看看茶叶。镜头：拍一杯茶。";
  expect(deliveryChecks(task)).toContain("请核对拍摄商品");
  final.note = "开场：看看旅行水壶。镜头：转动壶身。";
  expect(deliveryChecks(task)).toEqual([]);
  task.title = "请分析商品卡销量";
  final.receipt.tool = "summary";
  task.title += "，上期 20 件，本期 25 件";
  final.note = "增长25.00%。建议检查直播间停留率。";
  expect(deliveryChecks(task)).toContain("请核对销售渠道");
  task.title += "，并与直播间对比";
  expect(deliveryChecks(task)).toEqual([]);
});
