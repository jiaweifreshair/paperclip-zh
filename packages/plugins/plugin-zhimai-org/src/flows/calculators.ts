import { qianchuanChecks } from "../packs/qianchuan.js";

/**
 * Pluggable deterministic calculator packs for business flow compute steps.
 *
 * Key architectural fixes over the legacy string-soup implementation:
 * 1. Accepts structured key-value maps (plus unified `key=value`, `key：value`,
 *    `- key：value` parsing) where newer corrections deterministically win.
 * 2. Returns structured `outputs` (e.g. `{ 毛利分: 12000 }`) alongside a
 *    desensitized `draftSummary`, eliminating tail-line scraping (`R10 -> R12`)
 *    and downstream `Compute -> Draft 422 Self-DOS`.
 */

export type CalcOutcome = {
  kind: "need" | "checked";
  text: string;
  /** Safe high-level summary that may cross into downstream LLM draft context. */
  draftSummary?: string;
  /** Structured numeric/string outputs stored locally for downstream compute steps. */
  outputs?: Record<string, string | number>;
  missing?: string[];
};

export type CalculatorFn = (
  materials: Record<string, string>,
  priorOutputs: Record<string, Record<string, string | number>>,
) => CalcOutcome;

export interface CalculatorPack {
  id: string;
  fields: Record<string, string[]>;
  run(
    code: string,
    materials: Record<string, string>,
    priorOutputs: Record<string, Record<string, string | number>>,
  ): CalcOutcome | null;
}

const EMPTY_VALUES = new Set([
  "",
  "暂无",
  "无数据",
  "未知",
  "未提供",
  "缺失",
  "不详",
  "null",
  "n/a",
]);

/**
 * Unified key-value parser accepting `key=value`, `key＝value`, `key:value`,
 * `key：value`, and optional markdown bullet prefixes (`- `, `* `).
 * Later occurrences overwrite earlier ones so user corrections always take effect.
 */
export function parseStructuredText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine.trim().replace(/^[-*]\s+/, "");
    const match = /^([^:：=＝\n]{1,40})[=:：＝]\s*(.+)$/u.exec(cleaned);
    if (!match) continue;
    const key = match[1]!.trim();
    const value = match[2]!.trim();
    if (
      EMPTY_VALUES.has(value.toLowerCase()) ||
      /^[–—-]+$/.test(value) ||
      value.startsWith("未填") ||
      value.startsWith("待补")
    ) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

const HAOHU_FIELDS: Record<string, string[]> = {
  K11: ["时段", "基期", "延迟分钟", "最低样本", "偏差阈值百分点", "本期漏斗", "基期漏斗"],
  Q04: ["指标", "本期值", "基线值", "绝对偏差阈值", "样本量", "最低样本"],
  Q06: ["指标", "基期", "本期值", "基线值", "分项贡献"],
  C12: ["请求账户", "到账账户", "请求金额分", "到账金额分", "请求单号", "回执原单号", "充值流水", "充值终态"],
  C16: ["账户", "币种", "截止时点", "期初分", "充值分", "消耗分", "净调整分", "转出分", "期末分"],
  R10: ["期间", "税费口径", "实付分", "退款分", "补贴分", "销售成本分"],
  R12: ["期间", "税费口径", "毛利分", "变动费用分", "分摊版本", "未分摊分", "退款成熟度", "是否暂估"],
  F13: ["商品", "库存时点", "可售量", "独占配额", "共享池", "共同扣减规则"],
  M03: ["规则版本", "优惠资格", "数量", "单价分", "优惠分", "运费分", "实测分"],
  O09: ["支付单号", "退款号", "回执支付单号", "回执退款号", "核准分", "已退分", "渠道终态", "入账凭证"],
  L11: ["计划ID", "关联ID", "统计窗口", "总流量", "自然", "付费", "其他", "未知", "重叠"],
  E15: ["期间", "汇总口径", "总目标", "渠道目标"],
};

const SIGNED_FIELDS = new Set(["净调整分", "毛利分", "本期值", "基线值"]);

const need = (text: string, missing?: string[]): CalcOutcome => ({
  kind: "need",
  text,
  ...(missing ? { missing } : {}),
});

const ok = (
  text: string,
  draftSummary: string,
  outputs: Record<string, string | number> = {},
): CalcOutcome => ({
  kind: "checked",
  text,
  draftSummary,
  outputs,
});

function mergePriorOutputs(
  materials: Record<string, string>,
  priorOutputs: Record<string, Record<string, string | number>>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(materials)) {
    merged[k] = v;
  }
  // Freshly computed upstream step outputs (e.g. R10 -> 毛利分) take precedence
  // over stale initial/Feishu materials when the upstream compute ran in this case.
  for (const stepOut of Object.values(priorOutputs)) {
    for (const [k, v] of Object.entries(stepOut)) {
      merged[k] = String(v);
    }
  }
  return merged;
}

export const haohuCalculatorPack: CalculatorPack = {
  id: "haohu-ecommerce-v1",
  fields: HAOHU_FIELDS,
  run(code, materials, priorOutputs) {
    const required = HAOHU_FIELDS[code];
    if (!required) return null;
    const data = mergePriorOutputs(materials, priorOutputs);
    const val = (k: string) => (data[k] ?? "").trim();
    const missing = required.filter((k) => !val(k));
    if (missing.length > 0) {
      return need(`需要补充 ${missing.join("、")}`, missing);
    }

    const parseIntField = (k: string, raw = val(k), signed = false): number => {
      const n = Number(raw);
      if (!/^-?\d+$/.test(raw) || Math.abs(n) > 1e12 || (!signed && n < 0)) {
        throw new Error(`${k} 需要有效整数`);
      }
      return n;
    };
    const n = (k: string) => parseIntField(k, val(k), SIGNED_FIELDS.has(k));
    const positive = (k: string) => {
      const v = n(k);
      if (v <= 0) throw new Error(`${k} 应大于 0`);
      return v;
    };
    const parts = (k: string) => {
      const seen = new Set<string>();
      return val(k)
        .split(/[,，]/)
        .reduce((sum, item) => {
          const m = /^([^:：]+)[:：]\s*(-?\d+)$/.exec(item.trim());
          if (!m || seen.has(m[1]!.trim())) {
            throw new Error(`${k} 请填写不重复的 名称:整数，多个分项用逗号分隔`);
          }
          seen.add(m[1]!.trim());
          const total = sum + parseIntField(k, m[2]!, k === "分项贡献");
          if (!Number.isSafeInteger(total)) throw new Error("合计超出范围");
          return total;
        }, 0);
    };

    try {
      switch (code) {
        case "C12": {
          if (val("请求账户") !== val("到账账户") || val("请求单号") !== val("回执原单号")) {
            return need("账户或原单号不符，退回查证。");
          }
          const amount = positive("请求金额分");
          if (val("充值终态") !== "成功" || n("到账金额分") !== amount) {
            return need("未能核实全额到账，需复核终态和流水，不得重复充值。");
          }
          return ok(
            `提交的充值回执与请求匹配，全额 ${amount} 分。`,
            "C12 充值核验通过（账户、原单号、全额到账终态一致）。",
            { 到账核验通过: 1 },
          );
        }
        case "C16": {
          const delta =
            n("期初分") + n("充值分") - n("消耗分") + n("净调整分") - n("转出分") - n("期末分");
          if (delta !== 0) return need("账实存在差额，需核查流水（原始差额保留于本地账本）。");
          return ok(
            `${val("截止时点")} ${val("币种")} 账实差额 0 分。`,
            `C16 账实核平（币种 ${val("币种")}，差额为零）。`,
            { 账实差额分: 0 },
          );
        }
        case "R10": {
          const grossMargin = n("实付分") - n("退款分") + n("补贴分") - n("销售成本分");
          return ok(
            `${val("期间")} · ${val("税费口径")}\n毛利分=${grossMargin}`,
            `R10 商品毛利已完成核算（期间 ${val("期间")}，口径 ${val("税费口径")}）。`,
            { 毛利分: grossMargin, 期间: val("期间"), 税费口径: val("税费口径") },
          );
        }
        case "R12": {
          const contribution = n("毛利分") - n("变动费用分");
          const unallocated = n("未分摊分");
          return ok(
            `${val("期间")} · ${val("税费口径")} · ${val("分摊版本")} 经营贡献 ${contribution} 分，未分摊 ${unallocated} 分。退款成熟度 ${val("退款成熟度")}，暂估 ${val("是否暂估")}`,
            `R12 经营贡献已完成核算（版本 ${val("分摊版本")}，退款成熟度 ${val("退款成熟度")}，暂估 ${val("是否暂估")}）。`,
            { 经营贡献分: contribution, 未分摊分: unallocated },
          );
        }
        case "O09": {
          if (
            val("支付单号") !== val("回执支付单号") ||
            val("退款号") !== val("回执退款号") ||
            n("已退分") !== positive("核准分") ||
            val("渠道终态") !== "已到账"
          ) {
            return need("原支付、退款单、金额或终态未匹配，暂不核销。");
          }
          return ok(
            `提交的退款证据匹配 ${n("已退分")} 分。`,
            "O09 退款核销证据与渠道终态一致。",
            { 退款核销通过: 1 },
          );
        }
        case "M03": {
          const price = positive("数量") * n("单价分") - n("优惠分") + n("运费分");
          if (!Number.isSafeInteger(price) || price !== n("实测分")) {
            return need("试算与实测不一致，请核对规则。");
          }
          return ok(
            `到手价与实测一致 ${price} 分，规则 ${val("规则版本")}`,
            `M03 到手价与实测一致（规则版本 ${val("规则版本")}）。`,
            { 到手价分: price },
          );
        }
        case "F13": {
          const left = n("可售量") - parts("独占配额") - n("共享池");
          if (left < 0) return need(`库存超配 ${-left} 件。`);
          return ok(
            `库存可覆盖，剩余 ${left} 件。共享规则 ${val("共同扣减规则")}`,
            `F13 库存配额校验通过（可覆盖，共享规则 ${val("共同扣减规则")}）。`,
            { 剩余可售量: left },
          );
        }
        case "L11": {
          const delta =
            n("总流量") - n("自然") - n("付费") - n("其他") - n("未知") + n("重叠");
          if (delta !== 0) return need(`去重后流量差 ${delta}，核对同窗口来源。`);
          return ok(
            `${val("统计窗口")} 流量核平，自然 ${n("自然")}，付费 ${n("付费")}，其他 ${n("其他")}，未知 ${n("未知")}，重叠 ${n("重叠")}`,
            `L11 流量归因核平（统计窗口 ${val("统计窗口")}）。`,
            { 流量差额: 0 },
          );
        }
        case "E15": {
          const delta = n("总目标") - parts("渠道目标");
          if (delta !== 0) return need(`目标分配差额 ${delta}，请复核。`);
          return ok(
            `${val("期间")} · ${val("汇总口径")} 渠道合计 ${n("总目标")}`,
            `E15 目标拆解核平（期间 ${val("期间")}，口径 ${val("汇总口径")}）。`,
            { 目标分配差额: 0 },
          );
        }
        case "Q04": {
          if (n("样本量") < positive("最低样本")) return need("样本不足，暂不判断。");
          const diff = n("本期值") - n("基线值");
          const threshold = positive("绝对偏差阈值");
          const hit = Math.abs(diff) >= threshold;
          return ok(
            `${val("指标")} 本期 ${n("本期值")}，基线 ${n("基线值")}，偏差 ${diff}，${hit ? "命中" : "未命中"}阈值 ±${threshold}`,
            `Q04 指标 ${val("指标")} ${hit ? "命中" : "未命中"}偏差阈值。`,
            { 偏差值: diff, 命中阈值: hit ? 1 : 0 },
          );
        }
        case "Q06": {
          const diff = n("本期值") - n("基线值");
          const unexplained = diff - parts("分项贡献");
          return ok(
            `${val("指标")} 相对 ${val("基期")} 总差额 ${diff}，${val("分项贡献")}，未解释 ${unexplained}`,
            `Q06 指标 ${val("指标")} 分项拆解已完成。`,
            { 总差额: diff, 未解释差额: unexplained },
          );
        }
        case "K11": {
          const readFunnel = (k: string) => {
            const values = val(k)
              .split(/[,，]/)
              .map((x) => parseIntField(k, x.trim()));
            if (values.length !== 5 || values.some((x, i) => i > 0 && x > values[i - 1]!)) {
              throw new Error("请按同一人群填写 5 级非递增漏斗人数。");
            }
            return values;
          };
          const curr = readFunnel("本期漏斗");
          const base = readFunnel("基期漏斗");
          const minSample = positive("最低样本");
          const threshold = Number(val("偏差阈值百分点"));
          if (!(threshold > 0 && threshold <= 100)) {
            throw new Error("偏差阈值须在 0 至 100 个百分点之间。");
          }
          const stages = ["进入", "停留", "点击", "成交"].map((stage, i) => {
            if (Math.min(curr[i]!, base[i]!) < minSample) {
              throw new Error(`${stage} 分母样本不足，暂不判断。`);
            }
            const diffPp = 100 * (curr[i + 1]! / curr[i]! - base[i + 1]! / base[i]!);
            return {
              stage,
              hit: Math.abs(diffPp) + 1e-9 >= threshold,
              text: `${stage} ${curr[i + 1]}/${curr[i]} 对比 ${base[i + 1]}/${base[i]}，偏差 ${diffPp.toFixed(2)} 个百分点`,
            };
          });
          const firstHit = stages.find((s) => s.hit)?.stage ?? "未发现";
          return ok(
            `${val("时段")} 对比 ${val("基期")}，延迟 ${n("延迟分钟")} 分钟。首个转化偏离环节 ${firstHit}\n${stages.map((s) => s.text).join("\n")}`,
            `K11 漏斗核验完成（首个转化偏离环节：${firstHit}）。`,
            { 首个偏离环节: firstHit },
          );
        }
        default:
          return null;
      }
    } catch (err) {
      return need(err instanceof Error ? err.message : String(err));
    }
  },
};

export class CalculatorRegistry {
  private readonly packs = new Map<string, CalculatorPack>();

  private readonly explicitOnly = new Set<string>();

  constructor(initial?: CalculatorPack[]) {
    for (const pack of initial ?? [haohuCalculatorPack]) this.register(pack);
    if (!initial) {
      const checks = qianchuanChecks(haohuCalculatorPack);
      this.register(checks);
      this.explicitOnly.add(checks.id);
    }
  }

  register(pack: CalculatorPack): void {
    this.packs.set(pack.id, pack);
  }

  evaluate(
    packId: string | undefined,
    stepCode: string,
    materials: Record<string, string>,
    priorOutputs: Record<string, Record<string, string | number>>,
  ): CalcOutcome {
    if (packId) {
      const pack = this.packs.get(packId);
      const outcome = pack?.run(stepCode, materials, priorOutputs);
      if (outcome) return outcome;
      return need(`计算包 ${packId} 中未找到节点 ${stepCode} 的规则。`);
    }
    for (const pack of this.packs.values()) {
      if (this.explicitOnly.has(pack.id)) continue;
      const outcome = pack.run(stepCode, materials, priorOutputs);
      if (outcome) return outcome;
    }
    return need(`节点 ${stepCode} 暂无匹配的确定性核算规则。`);
  }
}
