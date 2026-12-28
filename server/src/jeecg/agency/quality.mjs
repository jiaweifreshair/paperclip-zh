import { check } from "../../services/collaboration/routing.mjs";
import { detectSensitiveLeak } from "../../../../packages/plugins/plugin-zhimai-org/src/flows/engine.ts";
import {
  display,
  labels,
  marker,
} from "../../../../deploy/jeecg/haohu/shop-logic.mjs";
export { marker, labels };
export const fields = {
  sales: ["上期件数", "本期件数"],
  live: ["曝光人数", "进房人数", "支付人数"],
  media: ["广告消耗（元）", "归因成交额（元）"],
  finance: [
    "实付（元）",
    "退款（元）",
    "成本（元）",
    "投放（元）",
    "其他变动费用（元）",
  ],
  refund: ["支付件数", "退款件数"],
};
const must = (ok, msg = "交付未通过逐项核对") => check(ok, msg, 422);
const bp = (p, q) => Math.round((10000 * p) / q + 1e-8);
export function measure(kind, v) {
  const money = kind === "finance" || kind === "media";
  must(
    Object.hasOwn(fields, kind) &&
      Array.isArray(v) &&
      v.length === fields[kind].length,
    "请按任务类型逐项填写数据，每张单只对应一家店",
  );
  must(
    v.every(
      (n) =>
        Number.isFinite(n) &&
        n >= 0 &&
        n <= 1e8 &&
        (money
          ? Math.abs(n * 100 - Math.round(n * 100)) < 0.00001
          : Number.isInteger(n)),
    ),
    "核对输入格式，金额最多两位小数，人数或件数为非负整数",
  );
  const [a, b, c, d, e] = money ? v.map((x) => Math.round(x * 100)) : v;
  must(a > 0, "分母为零，没有可比基数，请核实后重试");
  let expected, net, formula;
  switch (kind) {
    case "live":
      must(
        b > 0 && b <= a && c <= b,
        "请核对同一人群，曝光人数 ≥ 进房人数 ≥ 支付人数，进房不能为零",
      );
      expected = [bp(b, a), bp(c, b)];
      formula = "进房 ÷ 曝光，支付 ÷ 进房";
      break;
    case "sales":
      expected = [bp(b - a, a)];
      formula = "（本期 − 上期）÷ 上期";
      break;
    case "refund":
      must(b <= a, "退款件数不能大于同批支付件数");
      expected = [bp(b, a)];
      formula = "退款件数 ÷ 同批支付件数";
      break;
    case "media":
      expected = [bp(b, a)];
      formula = "归因成交额 ÷ 广告消耗";
      break;
    case "finance":
      must(b <= a, "退款超出本期实付，请按同一批订单核对");
      net = (a - b - c - d - e) / 100;
      expected = [bp(a - b - c - d - e, a)];
      formula =
        "净贡献额 = 实付 − 退款 − 成本 − 投放 − 其他变动费用，净贡献率 = 净贡献额 ÷ 实付";
      break;
  }
  const normalized = money ? v.map((n) => (Math.round(n * 100) * 1e6) / a) : v;
  must(
    normalized.every((x) => x <= 1e10),
    "比例异常，请核实单位",
  );
  return {
    expected,
    formula,
    normalized,
    net,
    summary:
      (net == null ? "" : "净贡献额 " + net.toFixed(2) + " 元，") +
      display(kind, expected),
  };
}
export function pack(t, slot) {
  return {
    task: t.id,
    store: t.store,
    round: t.round,
    kind: t.kind,
    agent: slot.agent,
    role: slot.role,
    normalized: measure(t.kind, t.values).normalized,
  };
}
export function verifyResult(t, slot, r, runId) {
  const p = pack(t, slot);
  must(
    r &&
      typeof r === "object" &&
      Object.keys(p).every(
        (k) => JSON.stringify(p[k]) === JSON.stringify(r[k]),
      ),
    "店铺、任务版本、岗位或数据快照不一致",
  );
  must(
    r.issueId === slot.issueId &&
      r.runId === runId &&
      runId &&
      typeof r.response === "string" &&
      r.response.length &&
      typeof r.model === "string" &&
      r.model.length,
    "缺少本次运行凭据",
  );
  must(
    typeof r.advice === "string" &&
      r.advice.trim().length >= 6 &&
      r.advice.length <= 220 &&
      !detectSensitiveLeak(r.advice) &&
      !/(已退款|已关停|已调整预算|已投放|已执行|https?:)/.test(r.advice),
    "岗位建议缺失或超出分析范围",
  );
  const truth = measure(t.kind, t.values);
  must(
    JSON.stringify(r.metrics) === JSON.stringify(truth.expected),
    "指标漏算或与独立复算不符，不允许交付",
  );
  return truth;
}
