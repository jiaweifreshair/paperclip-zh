import { readFileSync } from "node:fs";
import type { FlowDefinitionSpec, FlowStepSpec } from "../flows/engine.js";

type CatalogUnit = {
  name: string;
  role: string;
  mode: "gate" | "compute" | "draft";
  skill: string;
  input: string;
  output: string;
  check: string;
  fail: string;
};

type CatalogFile = {
  digest: string;
  units: Record<string, CatalogUnit>;
  roles: Record<string, { name: string }>;
  scenes: Array<{ id: string; name: string; detail: string; codes: string[] }>;
};

const HAOHU_REQUIRED_FIELDS: Record<string, string[]> = {
  A06: ["资质结论", "历史回款", "在外余额", "评级规则"],
  E03: ["指标定义卡", "可比期明细", "活动日历"],
  N10: ["关联包裹", "出库时间", "服务时限", "最新轨迹", "收货反馈"],
};

const SENSITIVE_DRAFT_FIELD_RE =
  /(?:金额|实付|退款分|毛利|余额|费用|消耗|成交额|账户|银行|卡号|流水|回执|回单|凭证|支付单号|退款号|请求单号|手机号|电话|身份证|密码|密钥|令牌|token|secret)/i;

function deriveSafeDraftAllowedFields(unit: CatalogUnit, required?: string[]): string[] {
  const fields = new Set<string>();
  const addSafe = (raw: string) => {
    const clean = raw.trim().replace(/^[-*·\s]+|[。；;.,\s]+$/g, "");
    if (!clean || clean.length > 32) return;
    if (SENSITIVE_DRAFT_FIELD_RE.test(clean)) return;
    fields.add(clean);
  };
  for (const field of required ?? []) addSafe(field);
  for (const token of (unit.input ?? "").split(/[、，,/；;\n]+/)) {
    addSafe(token);
  }
  return [...fields].slice(0, 16);
}

/**
 * Convert a tenant catalog JSON file (e.g. `皓湖电商运营/catalog.json`) into
 * portable, tenant-agnostic `FlowDefinitionSpec[]` for `zhimai_flow_install`.
 *
 * Notice how tenant-specific branching (`O02 -> O08`, `Q09 -> $end`) and
 * required field rules live strictly in the data pack, NEVER hardcoded in the engine.
 */
export function loadHaohuCatalogPack(catalogPath: string): {
  version: string;
  plans: FlowDefinitionSpec[];
} {
  const raw = JSON.parse(readFileSync(catalogPath, "utf8")) as CatalogFile;
  const version = `haohu-${raw.digest.slice(0, 12)}`;

  const plans: FlowDefinitionSpec[] = raw.scenes.map((scene) => {
    const steps: FlowStepSpec[] = scene.codes.map((code) => {
      const unit = raw.units[code];
      if (!unit) throw new Error(`Catalog unit ${code} missing in scene ${scene.id}`);
      const roleName = raw.roles[unit.role]?.name ?? unit.role;
      const requiredFields = HAOHU_REQUIRED_FIELDS[code];
      const draftAllowedFields =
        unit.mode === "draft" ? deriveSafeDraftAllowedFields(unit, requiredFields) : undefined;
      const step: FlowStepSpec = {
        code,
        name: unit.name,
        mode: unit.mode,
        role: unit.role,
        roleName,
        skill: unit.skill,
        input: unit.input,
        output: unit.output,
        check: unit.check,
        fail: unit.fail,
        ...(unit.mode === "compute" ? { calculatorPack: "haohu-ecommerce-v1" } : {}),
        ...(requiredFields ? { requiredFields } : {}),
        ...(draftAllowedFields && draftAllowedFields.length > 0 ? { draftAllowedFields } : {}),
      };

      // Declarative tenant branch rules (previously hardcoded inside Nuphos flow.ts + flow-delivery.ts).
      if (scene.id === "return" && code === "O02") {
        step.options = ["仅退款", "退货退款", "转人工"];
        step.branches = { 仅退款: "O08", 转人工: "$manual" };
      } else if (scene.id === "live" && code === "Q09") {
        step.mode = "gate";
        step.options = ["涉及投放", "不涉及投放", "转人工"];
        step.branches = { 不涉及投放: "$end", 转人工: "$manual" };
      } else if (step.mode === "gate") {
        step.options = ["通过", "退回", "转人工"];
        step.branches = { 转人工: "$manual" };
      }

      return step;
    });

    return {
      scene: scene.id,
      name: scene.name,
      detail: scene.detail,
      steps,
    };
  });

  return { version, plans };
}
