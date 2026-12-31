// The MCP schema is also the runtime allowlist. Never accept a route, caller,
// arbitrary command, test result or host path from tool arguments.
const uuid = {
  type: "string",
  pattern: "^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$",
};
const hash = { type: "string", pattern: "^[a-f0-9]{64}$" };
const text = (maxLength, minLength = 1) => ({
  type: "string",
  minLength,
  maxLength,
});
const one = (...values) => ({ type: "string", enum: values });
const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const scope = { companyId: uuid, projectId: uuid };
const revision = { caseId: uuid, expectedRev: { type: "integer", minimum: 0 } };
const evidence = text(1300, 5);
function change(action, props) {
  return object({
    action: one(action),
    ...(action === "start" ? {} : revision),
    ...props,
  });
}
const operations = [
  change("start", {
    requestId: uuid,
    title: text(80),
    objective: text(160),
    acceptance: text(220, 5),
  }),
  change("draft", { step: one("D00", "D01"), evidence }),
  change("develop", { candidate: hash, evidence }),
  change("test", { candidate: hash }),
  change("preflight", {
    candidate: hash,
    artifact: hash,
    environment: text(64),
    rollback: text(240, 5),
    evidence,
  }),
  change("release", {
    artifact: hash,
    deployed: hash,
    health: one("pass", "fail"),
    receipt: text(120, 5),
    evidence,
  }),
  change("verify", { artifact: hash, evidence }),
  change("confirm", {
    step: one("G01", "G03", "G04", "G_RELEASE", "G05"),
    decision: one(
      "通过",
      "退回",
      "批准发布",
      "退回开发",
      "已上线",
      "异常转人工",
      "重新分析",
    ),
    evidence,
  }),
  change("deliver", { decision: one("accept", "return"), evidence }),
];
export const devSchemas = {
  status: object({ ...scope, caseId: uuid }, Object.keys(scope)),
  sync_ontology: object({ ...scope, caseId: uuid }),
  test: object({ projectId: uuid }),
  preview: object({ ...scope, change: { oneOf: operations } }),
  apply: object({
    ...scope,
    digest: hash,
    approved: { type: "boolean", const: true },
  }),
};
export function valid(schema, v) {
  if (schema.oneOf) return schema.oneOf.some((s) => valid(s, v));
  if (schema.type === "object")
    return (
      !!v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      schema.required.every((k) => Object.hasOwn(v, k)) &&
      Object.keys(v).every(
        (k) =>
          Object.hasOwn(schema.properties, k) &&
          valid(schema.properties[k], v[k]),
      )
    );
  if (schema.type === "integer")
    return Number.isSafeInteger(v) && v >= schema.minimum;
  if (schema.type === "boolean") return v === schema.const;
  return (
    typeof v === "string" &&
    v.trim() === v &&
    (!schema.enum || schema.enum.includes(v)) &&
    (!schema.pattern || new RegExp(schema.pattern).test(v)) &&
    (schema.maxLength === undefined || v.length <= schema.maxLength) &&
    (schema.minLength === undefined || v.length >= schema.minLength) &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v) &&
    !/(?:-----BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+\S+|(?:api[_-]?key|token|password|密钥|密码|口令)\s*[=:]\s*\S+|(?:sk|pcp_board)[_-][a-z0-9_-]{16,}|\b[\w.+-]+@[\w.-]+\.\w+)/i.test(
      v.normalize("NFKC"),
    )
  );
}
export function devTools(tool) {
  return [
    tool(
      "dev_status",
      "检查当前项目的五岗绑定和已启用流程。指定 caseId 时读取实际进度、测试结论与交付状态。",
      devSchemas.status,
      false,
      true,
    ),
    tool("dev_sync_ontology", "仅向宿主配置的本体服务重试发送已签收版本，不改变研发状态。", devSchemas.sync_ontology, true, true),
    tool(
      "dev_test",
      "在宿主已授权的受信工作树运行宿主指定的项目回归测试，返回本次候选摘要和用例计数。不提交结果。",
      devSchemas.test,
      true,
      false,
    ),
    tool(
      "dev_preview",
      "预览启动、阶段成果、独立复测、人工决定或交付。test 会在受信工作树实际运行宿主指定的测试。只生成待审阅的变更，不写入协同。",
      devSchemas.preview,
      true,
      true,
    ),
    tool(
      "dev_apply",
      "仅在用户明确核准该项目的本次预览后提交一次。人工决定必须由本人确认。服务会复核版本、测试证据并读回。不会执行发布脚本。",
      devSchemas.apply,
      true,
      true,
    ),
  ];
}
