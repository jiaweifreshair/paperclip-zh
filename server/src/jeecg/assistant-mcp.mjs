import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import {
  devSchemas,
  valid,
} from "../../../deploy/zhimai-iteration/dev-schema.mjs";
import { serve } from "../../../deploy/zhimai-iteration/stdio.mjs";
import { UserError } from "../services/collaboration/errors.mjs";

const protocolVersion = "2025-06-18";
const uuid = devSchemas.status.properties.projectId;
const digest = devSchemas.apply.properties.digest;
const text = { type: "string", minLength: 1, maxLength: 180 };
function tool(name, description, properties, readOnlyHint = false) {
  return {
    name: "xingyao_" + name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
    annotations: { readOnlyHint, openWorldHint: false },
  };
}

const registry = {
  listTasks: tool("list_tasks", "查看当前账号的个人待办。", {}, true),
  recall: tool("recall", "检索当前账号已确认的记忆。", { text }, true),
  remember: tool("remember", "保存本人确认的工作偏好。", {
    text,
    eventId: uuid,
  }),
  plan: tool("plan", "根据需求及有权使用的资料生成计划预览。", {
    text: { type: "string", minLength: 5, maxLength: 160 },
    projectId: uuid,
    sourceIds: { type: "array", items: uuid, uniqueItems: true, maxItems: 8 },
    scenario: {
      type: "string",
      enum: ["auto", "personal", "research", "operations", "development"],
    },
  }),
  saveTask: tool("save_task", "将当前预览保存为个人待办。", { digest }),
  setTask: tool("set_task", "按版本完成或重新打开个人待办。", {
    id: uuid,
    status: { type: "string", enum: ["todo", "done"] },
    revision: { type: "integer", minimum: 1 },
  }),
  dispatch: tool(
    "dispatch",
    "经本人确认后将已预览的需求提交到获授权的研发项目。",
    {
      digest,
      confirmed: { type: "boolean", const: true },
    },
  ),
};

function matches(field, value) {
  if (field.type !== "array")
    return (
      valid(field, value) && (field.type !== "string" || value.isWellFormed())
    );
  return (
    Array.isArray(value) &&
    value.length <= field.maxItems &&
    Reflect.ownKeys(value).length === value.length + 1 &&
    Array.from(value).every((id) => valid(field.items, id)) &&
    new Set(value).size === value.length
  );
}

// Validate before serialization so e.g. extra undefined properties cannot vanish.
function accepts({ inputSchema: { properties, required } }, args) {
  return (
    args !== null &&
    typeof args === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(args)) &&
    Reflect.ownKeys(args).length === required.length &&
    required.every((key) => {
      const entry = Object.getOwnPropertyDescriptor(args, key);
      return entry?.enumerable && matches(properties[key], entry.value);
    })
  );
}

function frame(id, method, params) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
}

// A new pair of private streams and one host-bound operation per call.
// Session, principal and permission checks stay in the host closure.
export async function callAssistantTool(action, args, execute) {
  const selected =
    typeof action === "string" &&
    Object.hasOwn(registry, action) &&
    registry[action];
  if (!selected || !accepts(selected, args))
    throw new UserError(422, "请检查星鳐工具和操作参数。");
  const request = frame(3, "tools/call", {
    name: selected.name,
    arguments: args,
  });
  const input = new PassThrough(),
    output = new PassThrough();
  const reader = createInterface({ input: output, crlfDelay: Infinity });
  const replies = reader[Symbol.asyncIterator]();
  let userError,
    invoked = false;
  const server = serve({
    tools: [selected],
    input,
    output,
    async invoke(name, argumentsFromWire) {
      if (
        invoked ||
        name !== selected.name ||
        !accepts(selected, argumentsFromWire)
      )
        throw new Error();
      invoked = true;
      try {
        return await execute({ action, ...argumentsFromWire });
      } catch (error) {
        // serve redacts all exceptions. Keep only the trusted business error
        // in the local call scope; never copy exception detail into MCP frames.
        if (error instanceof UserError) userError = error;
        throw error;
      }
    },
  }).finally(() => output.end());

  async function reply(id) {
    const { value } = await replies.next();
    const message = JSON.parse(value);
    if (
      message?.jsonrpc !== "2.0" ||
      message.id !== id ||
      message.error ||
      !message.result
    )
      throw new Error();
    return message.result;
  }

  try {
    input.write(
      frame(1, "initialize", {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "xingyao", version: "1.0.0" },
      }),
    );
    const init = await reply(1);
    if (init.protocolVersion !== protocolVersion || !init.capabilities?.tools)
      throw new Error();
    input.write(frame(undefined, "notifications/initialized"));
    input.write(frame(2, "tools/list", {}));
    const { tools } = await reply(2);
    if (tools.length !== 1 || tools[0].name !== selected.name)
      throw new Error();
    input.end(request);
    const outcome = await reply(3);
    if (outcome.isError || !invoked || !outcome.structuredContent)
      throw new Error();
    return { tool: tools[0].name, result: outcome.structuredContent };
  } catch {
    throw (
      userError ??
      new UserError(502, "星鳐未能确认操作结果，请先核对当前状态。")
    );
  } finally {
    if (!input.writableEnded) input.end();
    await server.catch(() => {});
    reader.close();
  }
}
