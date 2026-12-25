import { createHash } from "node:crypto";
import type { CalcOutcome, CalculatorPack } from "../flows/calculators.js";

// These checks validate the supplied ledger. They never call a payment provider,
// reserve real money, or substitute for the operator's authorization evidence.
const fields: Record<string, string[]> = {
  C05: [
    "授权状态",
    "授权账户",
    "请求账户",
    "请求单号",
    "资金方式",
    "请求金额分",
    "单笔上限分",
    "周期上限分",
    "周期已用分",
    "余额分",
    "预警阈值分",
    "余额状态",
  ],
  C06: ["预存分", "已占用分", "本次锁定分"],
  D10: ["期间", "核算口径", "服务收入分", "净返点分", "其他收入分", "归属成本分", "代收充值本金分"],
  D19: ["未分摊费用分", "内部抵销净额分"],
};

const need = (text: string): CalcOutcome => ({ kind: "need", text });
const checked = (text: string, outputs: Record<string, string | number>): CalcOutcome => ({
  kind: "checked",
  text,
  draftSummary: text,
  outputs,
});

export function qianchuanChecks(base: CalculatorPack): CalculatorPack {
  const required = { ...fields, C12: base.fields.C12 } as Record<string, string[]>;
  return {
    id: "qianchuan-v1",
    fields: required,
    run(code, data, prior) {
      if (!Object.hasOwn(required, code)) return null;
      const get = (key: string) => data[key]?.trim() ?? "";
      const missing = required[code]!.filter((key) => !get(key));
      if (missing.length) return need("需要补充 " + missing.join("、"));
      // A later supply may edit an earlier field. Bind each result to the exact
      // inputs previously checked, while keeping them out of the public summary.
      const fingerprint = (step: string) =>
        createHash("sha256")
          .update(JSON.stringify(required[step]!.map(get)))
          .digest("hex");
      const same = (step: string) => prior[step]?.inputDigest === fingerprint(step);
      const amount = (key: string, signed = false) => {
        const value = get(key);
        if (!/^-?\d{1,13}$/.test(value) || Math.abs(Number(value)) > 1e12 || (!signed && Number(value) < 0)) {
          throw new Error(key + "须为范围内的整数分");
        }
        return Number(value);
      };

      try {
        if (code === "D10") {
          const revenue = amount("服务收入分") + amount("净返点分", true) + amount("其他收入分");
          amount("代收充值本金分"); // Separate pass-through, never recognized as service revenue.
          return checked("客户贡献汇总已核算，代收本金单列。", {
            inputDigest: fingerprint(code),
            营业收入分: revenue,
            贡献利润分: revenue - amount("归属成本分"),
          });
        }
        if (code === "D19") {
          if (!same("D10")) return need("客户贡献明细或口径已变化，请恢复原数据或重新发起核算。");
          const revenue = Number(prior.D10!.营业收入分);
          const profit = Number(prior.D10!.贡献利润分) - amount("未分摊费用分") + amount("内部抵销净额分", true);
          if (![revenue, profit].every(Number.isSafeInteger)) return need("缺少有效的上一步核算结果。");
          return checked("整体利润已核算，内部抵销按有符号净影响计入。", {
            整体利润分: profit,
            利润率: revenue === 0 ? "不适用" : ((100 * profit) / revenue).toFixed(2) + "%",
          });
        }
        if (code === "C05") {
          if (get("授权状态") !== "有效" || get("授权账户") !== get("请求账户") || get("资金方式") !== "预存") {
            return need("授权状态、账户或资金方式不符，禁止垫资，请人工核查。");
          }
          if (get("余额状态") !== "已刷新" || amount("余额分") >= amount("预警阈值分")) {
            return need("未核实最新余额低于阈值，暂停充值演练。");
          }
          const value = amount("请求金额分");
          if (!value || value > amount("单笔上限分") || value + amount("周期已用分") > amount("周期上限分")) {
            return need("请求须为正数且不能超过单笔或周期限额，请转授权人复核。");
          }
          return checked("预存授权和额度样例核验通过。", { inputDigest: fingerprint(code) });
        }
        if (!same("C05")) return need("授权或请求与核验记录不符，需恢复原记录或重新发起。");
        if (code === "C06") {
          const locked = amount("本次锁定分");
          if (locked !== amount("请求金额分") || locked > amount("预存分") - amount("已占用分")) {
            return need("预存可用额不足或锁定额与申请不符，不得改走垫资。");
          }
          return checked("模拟锁定凭证与可用预存款核对通过。", { inputDigest: fingerprint(code) });
        }
        if (!same("C06")) return need("锁定凭证发生变化，须回查原单，不得重复提交。");
        return base.run(code, data, prior);
      } catch (error) {
        return need(error instanceof Error ? error.message : "核验资料不完整");
      }
    },
  };
}
