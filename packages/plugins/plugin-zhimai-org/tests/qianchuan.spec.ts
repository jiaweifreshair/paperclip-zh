import { describe, expect, it } from "vitest";
import { CalculatorRegistry } from "../src/flows/calculators.js";

const registry = new CalculatorRegistry();
const evaluate = (step: string, data: Record<string, string>, prior = {}) =>
  registry.evaluate("qianchuan-v1", step, data, prior);
const request = {
  授权状态: "有效",
  授权账户: "SAMPLE",
  请求账户: "SAMPLE",
  请求单号: "REF",
  资金方式: "预存",
  请求金额分: "120",
  单笔上限分: "120",
  周期上限分: "200",
  周期已用分: "80",
  余额分: "4",
  预警阈值分: "5",
  余额状态: "已刷新",
};
const reserve = { ...request, 预存分: "130", 已占用分: "10", 本次锁定分: "120" };
const receipt = {
  ...reserve,
  到账账户: "SAMPLE",
  回执原单号: "REF",
  到账金额分: "120",
  充值流水: "TX",
  充值终态: "成功",
};

describe("qianchuan-v1 sandbox checks", () => {
  it("requires explicit opt-in and allows exact caps only below the balance threshold", () => {
    expect(registry.evaluate(undefined, "C05", request, {}).kind).toBe("need");
    expect(evaluate("C05", request).kind).toBe("checked");
    for (const patch of [
      { 授权状态: "失效" },
      { 资金方式: "垫资" },
      { 请求账户: "OTHER" },
      { 周期已用分: "81" },
      { 请求金额分: "121" },
      { 请求金额分: "0" },
      { 余额分: "5" },
      { 余额状态: "过期" },
      { 请求金额分: "1.2" },
      { 单笔上限分: "" },
      { 请求金额分: "1e2" },
    ])
      expect(evaluate("C05", { ...request, ...patch } as Record<string, string>).kind).toBe("need");
  });
  it("detects changes after an earlier approval, unavailable funds and mismatched receipts", () => {
    const C05 = evaluate("C05", request).outputs;
    const prior = { C05 };
    expect(evaluate("C06", reserve, prior).kind).toBe("checked");
    for (const patch of [{ 已占用分: "11" }, { 本次锁定分: "12" }, { 请求单号: "CHANGED" }, { 授权状态: "失效" }])
      expect(evaluate("C06", { ...reserve, ...patch } as Record<string, string>, prior).kind).toBe("need");
    const locked = { ...prior, C06: evaluate("C06", reserve, prior).outputs };
    expect(evaluate("C12", receipt, locked).kind).toBe("checked");
    for (const patch of [
      { 到账金额分: "1" },
      { 请求金额分: "1", 到账金额分: "1", 本次锁定分: "1" },
      { 预存分: "999" },
      { 充值终态: "未知" },
      { 回执原单号: "OTHER" },
    ])
      expect(evaluate("C12", { ...receipt, ...patch } as Record<string, string>, locked).kind).toBe("need");
    expect(evaluate("C12", receipt).kind).toBe("need");
  });
  it("excludes principal, handles losses and does not invent a margin on zero revenue", () => {
    const data = {
      期间: "示例月",
      核算口径: "不含税",
      服务收入分: "150",
      净返点分: "-10",
      其他收入分: "60",
      归属成本分: "130",
      代收充值本金分: "3000",
      未分摊费用分: "90",
      内部抵销净额分: "0",
    };
    const D10 = evaluate("D10", data).outputs;
    expect(D10?.贡献利润分).toBe(70);
    const result = evaluate("D19", data, { D10 });
    expect(result.outputs).toMatchObject({ 整体利润分: -20, 利润率: "-10.00%" });
    expect(result.draftSummary).not.toContain("-20");
    expect(evaluate("D19", { ...data, 期间: "次月" }, { D10 }).kind).toBe("need");
    const zero = { ...data, 服务收入分: "0", 净返点分: "0", 其他收入分: "0" };
    expect(evaluate("D19", zero, { D10: evaluate("D10", zero).outputs }).outputs?.利润率).toBe("不适用");
  });
});
