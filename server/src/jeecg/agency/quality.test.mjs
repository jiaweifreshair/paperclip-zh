import test from "node:test";
import assert from "node:assert/strict";
import { measure, verifyResult, pack } from "./quality.mjs";
import { calculate } from "../../../../deploy/jeecg/haohu/shop-logic.mjs";
const examples = [
  ["sales", [120, 90], [-2500]],
  ["live", [3000, 600, 30], [2000, 500]],
  ["media", [600, 2400], [40000]],
  ["finance", [5000, 1000, 2000, 900, 300], [1600]],
  ["refund", [50, 3], [600]],
];
test("五类指标与岗位独立复算一致，金额留在本机", () => {
  for (const [kind, values, expected] of examples) {
    const m = measure(kind, values);
    assert.deepEqual(m.expected, expected);
    assert.deepEqual(calculate(kind, m.normalized), expected);
    if (kind === "finance") assert.equal(m.net, 800);
  }
});
test("缺数、分母为零、同单两家店、漏斗倒挂、件数混入投产均被拒绝", () => {
  for (const [k, v] of [
    ["live", [30, 20]],
    ["sales", [0, 20]],
    ["sales", [120, 90, 80, 100]],
    ["live", [20, 40, 10]],
    ["media", [200, 160, 600, 2400]],
    ["media", [42, null]],
    ["sales", ["", 42]],
    ["sales", [1, -1]],
  ])
    assert.throws(() => measure(k, v));
});
test("店铺、版本、指标、Agent 与运行任一不符均不交付", () => {
  const task = {
    id: "t",
    store: "one",
    round: 1,
    kind: "live",
    values: [3000, 600, 30],
  };
  const slot = { agent: "a", role: "live", issueId: "i" };
  const p = pack(task, slot);
  const result = {
    ...p,
    issueId: "i",
    runId: "r",
    metrics: [2000, 500],
    advice: "建议对比相同时段的入场来源",
    model: "grok",
    response: "g1",
  };
  assert(verifyResult(task, slot, result, "r"));
  for (const bad of [
    { store: "two" },
    { metrics: [2000] },
    { metrics: [2000, 501] },
    { metrics: [2000, 500, 0] },
    { kind: "sales" },
    { agent: "b" },
    { round: 2 },
    { runId: "s" },
    { advice: "" },
    { response: null },
  ])
    assert.throws(() => verifyResult(task, slot, { ...result, ...bad }, "r"));
});
