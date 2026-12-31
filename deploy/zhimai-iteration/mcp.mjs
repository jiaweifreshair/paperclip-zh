import { codingService, codingTools } from "./codex-worker.mjs";
import { createDevLoop } from "./dev-loop.mjs";
import { devTools } from "./dev-schema.mjs";
import {
  blueprint,
  listSkills,
  renderFlow,
  requestSchema,
} from "./blueprint.mjs";
import { importIteration } from "./import-client.mjs";
import { serve } from "./stdio.mjs";

const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const uid = {
  type: "string",
  pattern: "^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$",
};
const roles = ["rd_biz", "rd_pm", "rd_dev", "rd_qa", "rd_ops"];
const agents = object(Object.fromEntries(roles.map((k) => [k, uid])));
const allowedSkillIds = listSkills().map((s) => s.skill);
const bindings = {
  type: "array",
  minItems: 1,
  maxItems: 5,
  items: object({
    agentId: uid,
    skills: {
      type: "array",
      minItems: 1,
      maxItems: allowedSkillIds.length,
      uniqueItems: true,
      items: { type: "string", enum: allowedSkillIds },
    },
  }),
};
const confirm = object({
  digest: { type: "string", pattern: "^[0-9a-f]{64}$" },
  companyId: uid,
  approved: { type: "boolean", const: true },
});
function tool(name, description, inputSchema, write = false, remote = false) {
  return {
    name: "zhimai_" + name,
    description,
    inputSchema,
    annotations: {
      readOnlyHint: !write,
      destructiveHint: false,
      idempotentHint: !write,
      openWorldHint: remote,
    },
  };
}
export const tools = [
  ...devTools(tool),
  ...codingTools(tool),
  tool(
    "skills",
    "列出智脉可用技能、来源、适用岗位及可选项。不会连接管理端。",
    object({}),
  ),
  tool(
    "plan",
    "离线检查需求并预览岗位、技能及暂停的首单。完整模式需提供 key、project、title、owner、objective、acceptance。",
    object({ request: requestSchema }),
  ),
  tool(
    "preview",
    "对指定组织预检新增资源、重名冲突和技能复用，返回本次计划的摘要。不会写入。",
    object({ companyId: uid, request: requestSchema }),
    false,
    true,
  ),
  tool(
    "create",
    "仅在用户确认该组织和预览内容后创建待启用的配置。用同会话的预览摘要，失败先核对。",
    confirm,
    true,
    true,
  ),
  tool(
    "assign_preview",
    "给已有岗位追加技能前，用真实 Agent ID 核对归属和缺项。不会删除原绑定。",
    object({ companyId: uid, bindings }),
    false,
    true,
  ),
  tool(
    "assign",
    "按已确认的岗位绑定预览追加缺失技能并读回。不会给人授予权限。",
    confirm,
    true,
    true,
  ),
  tool(
    "flow",
    "用已核实的项目、工作区及岗位编号，离线生成项目专属 12 步流程及人岗绑定草案。不会安装或发版。",
    object({
      request: requestSchema,
      ids: object({ projectId: uid, workspaceId: uid, agents }),
    }),
  ),
];

function match(obj, ...expected) {
  return (
    obj &&
    typeof obj === "object" &&
    !Array.isArray(obj) &&
    Object.keys(obj).length === expected.length &&
    expected.every((k) => Object.hasOwn(obj, k))
  );
}
function okBindings(value) {
  const allowed = bindings.items.properties.skills.items.enum;
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 5 &&
    value.every(
      (b) =>
        match(b, "agentId", "skills") &&
        Array.isArray(b.skills) &&
        b.skills.length > 0 &&
        b.skills.every((s) => allowed.includes(s)),
    )
  );
}
const invalid = {
  error:
    "配置不符合要求。请检查模式、项目标识、人员编号、技能名及验收条件，不要提供凭据。",
};
const apiTools = codingTools((name, description, ...rest) =>
  tool(
    name.replace(/^codex_/, "engineering_"),
    name === "codex_status"
      ? "检查 97API OpenAI 兼容接口的服务端配置和限额，不发起计费请求。"
      : description.replaceAll("Codex", "97API"),
    ...rest,
  ),
);
export function createService({
  env = process.env,
  transport = fetch,
  modelRequest = fetch,
  now = Date.now,
} = {}) {
  const api = env.PAPERCLIP_ENGINEERING_PROVIDER === "97api";
  const activeTools =
    env.PAPERCLIP_ENGINEERING_PROVIDER === undefined
      ? tools
      : [
          ...tools.filter((t) => !t.name.startsWith("zhimai_codex_")),
          ...(api ? apiTools : []),
        ];
  const companyId = env.PAPERCLIP_COMPANY_ID,
    url = env.PAPERCLIP_URL,
    token = env.PAPERCLIP_TOKEN;
  const writesEnabled = env.PAPERCLIP_ENABLE_WRITES === "1";
  // Keep only the most recent preview in this stdio session. No credentials go into the plan.
  let pending;
  const devLoop = createDevLoop({ env, transport, now });
  const coding = codingService({
    modelRequest,
    env,
    transport,
    now,
    status: (args) => devLoop("zhimai_dev_status", args),
  });
  async function run(payload, apply = false, expectedDigest) {
    const options = { url, companyId, token, apply, expectedDigest };
    if (payload.source)
      return importIteration({ ...options, source: payload.source }, transport);
    const { assignSkills } = await import("./assign-skills.mjs");
    return assignSkills({ ...options, bindings: payload.bindings }, transport);
  }
  async function invoke(name, args) {
    if (!activeTools.some((t) => t.name === name)) return invalid;
    if (name.startsWith("zhimai_engineering_"))
      return coding(name.replace("zhimai_engineering_", "zhimai_codex_"), args);
    if (name.startsWith("zhimai_codex_")) return coding(name, args);
    if (name.startsWith("zhimai_dev_")) return devLoop(name, args);
    try {
      if (name === "zhimai_skills" && match(args))
        return { skills: listSkills(), writesEnabled };
      if (name === "zhimai_plan" && match(args, "request")) {
        const { plan, source } = blueprint(args.request);
        return {
          mode: "offline",
          plan,
          fileCount: source.expectedFileCount,
          applied: false,
        };
      }
      if (name === "zhimai_flow" && match(args, "request", "ids")) {
        return {
          mode: "offline",
          ...renderFlow(args.request, args.ids),
          applied: false,
        };
      }
    } catch {
      return invalid;
    }
    if (!companyId || !url || !token)
      return {
        error: "未配置原生管理端地址、组织编号或管理凭据。可先使用离线计划。",
      };
    if (args?.companyId !== companyId)
      return { error: "目标组织与已配置组织不一致。" };
    if (["zhimai_preview", "zhimai_assign_preview"].includes(name)) {
      pending = undefined;
      let payload, summary;
      try {
        if (name === "zhimai_preview" && match(args, "companyId", "request")) {
          const { source, plan } = blueprint(args.request);
          payload = { source };
          summary = plan;
        } else if (
          name === "zhimai_assign_preview" &&
          match(args, "companyId", "bindings") &&
          okBindings(args.bindings)
        ) {
          payload = { bindings: structuredClone(args.bindings) };
        } else return invalid;
      } catch {
        return invalid;
      }
      try {
        const result = await run(payload);
        pending = {
          payload,
          digest: result.digest,
          expires: now() + 15 * 60 * 1000,
        };
        return {
          ...result,
          target: new URL(url).origin,
          writesEnabled,
          summary,
          expiresAt: new Date(pending.expires).toISOString(),
        };
      } catch {
        return {
          error:
            "管理端预览未通过。请核对原生接口、组织权限、岗位支持和同名冲突，尚未写入。",
        };
      }
    }
    if (!["zhimai_create", "zhimai_assign"].includes(name)) return invalid;
    if (!writesEnabled) return { error: "当前 MCP 仅允许预览。" };
    if (
      !match(args, "companyId", "digest", "approved") ||
      args.approved !== true ||
      !pending ||
      pending.digest !== args.digest ||
      (name === "zhimai_create") !== !!pending.payload.source ||
      now() >= pending.expires
    ) {
      return { error: "缺少同一组织的有效确认，或预览已失效。请重新预览。" };
    }
    const { payload, digest } = pending;
    pending = undefined;
    try {
      return await run(payload, true, digest);
    } catch (error) {
      const confirmed = Array.isArray(error.verifiedAgentIds)
        ? error.verifiedAgentIds.filter(
            (x) => typeof x === "string" && new RegExp(uid.pattern).test(x),
          )
        : [];
      const message = confirmed.length
        ? "已读回的岗位编号为 " + confirmed.join("、") + "。"
        : "";
      return {
        error:
          message +
          "创建或读回未完成。计划可能已变化，操作可能部分生效，请先核对管理端，勿直接重试。",
      };
    }
  }
  return { tools: activeTools, invoke };
}
// A remote engineering runner must never expose board writes or human approvals.
export function createCodexService({
  env = process.env,
  transport,
  now,
  modelRequest,
} = {}) {
  const service = createService({
    env: {
      ...env,
      PAPERCLIP_ENABLE_WRITES: "0",
      PAPERCLIP_ENABLE_DECISIONS: "0",
    },
    transport,
    modelRequest,
    now,
  });
  const selected = service.tools.filter((t) =>
    [
      "zhimai_engineering_status",
      "zhimai_engineering_preview",
      "zhimai_engineering_run",
      "zhimai_codex_status",
      "zhimai_codex_preview",
      "zhimai_codex_run",
    ].includes(t.name),
  );
  return {
    tools: selected,
    async invoke(name, args) {
      if (!selected.some((t) => t.name === name))
        return { error: "执行机不提供组织变更、审批或发布操作。" };
      return service.invoke(name, args);
    },
  };
}
export function createEngineeringService(options = {}) {
  const env = options.env ?? process.env;
  if (
    env.PAPERCLIP_ENGINEERING_PROVIDER !== undefined &&
    env.PAPERCLIP_ENGINEERING_PROVIDER !== "97api"
  )
    throw Error("工程服务只允许配置 97API");
  return createCodexService({
    ...options,
    env: { ...env, PAPERCLIP_ENGINEERING_PROVIDER: "97api" },
  });
}
export async function start({
  codexOnly = false,
  engineeringOnly = false,
} = {}) {
  if (codexOnly && process.env.PAPERCLIP_ENGINEERING_PROVIDER !== undefined)
    throw Error("工程服务已指定 API 渠道。");
  await serve(
    engineeringOnly
      ? createEngineeringService()
      : codexOnly
        ? createCodexService()
        : createService(),
  );
}
