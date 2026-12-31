import { createRequire } from "node:module";
import { check, UserError } from "../services/collaboration/errors.mjs";
import { instructionRole } from "../services/collaboration/instruction-role.mjs";

const require = createRequire(import.meta.url);
const instruction =
  "你是智脉个人 AI 总助星鳐。请用用户的语言简洁回答本条问题。你只收到本条问题，没有历史、个人记忆、文档或系统访问权限。不要索要或透露凭据，不要声称已经执行操作、创建任务或完成审批。";

function safe(text, limit, token, detectSensitiveLeak) {
  return (
    typeof text === "string" &&
    text.length <= limit &&
    text.isWellFormed() &&
    text.trim() !== "" &&
    !text.includes(token) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(text) &&
    !/(?:\bBearer\s+\S+|\btoken\s*[:=]\s*\S+|(?:密码|口令|密钥|验证码)\s*(?:是|为|[:=])\s*\S+|https?:\/\/[^\s]+[?@])/iu.test(
      text.normalize("NFKC"),
    ) &&
    !detectSensitiveLeak(text)
  );
}

// The gateway owns member checks and per-question consent. The optional
// transport accepts a string only, with no access to the session or store.
export function createAssistantAnswer(env, request = fetch) {
  if (env.ZM_ASSISTANT_ANSWER !== "1" || !env.ZM_CHAT_MODEL) return null;

  let target, token, detectSensitiveLeak;
  try {
    // Keep the normal, offline assistant usable without the model runtime.
    const {
      resolveExecution,
    } = require("../services/collaboration/execution-config.mjs");
    ({
      detectSensitiveLeak,
    } = require("../../../packages/plugins/plugin-zhimai-org/src/flows/engine.ts"));
    ({ target } = resolveExecution(
      {
        execution: { runner: "model", model: env.ZM_CHAT_MODEL, tool: "none" },
      },
      false,
      env,
    ));
    token = target.keyEnv && env[target.keyEnv];
    if (
      new URL(target.url).protocol !== "https:" ||
      typeof token !== "string" ||
      !token ||
      /\s/.test(token) ||
      typeof detectSensitiveLeak !== "function"
    )
      return null;
  } catch {
    return null;
  }

  return async (text) => {
    check(
      safe(text, 4000, token, detectSensitiveLeak),
      "请输入 1 至 4000 字的普通问题，先移除凭据、联系方式和敏感业务数据。",
      422,
    );
    // A single bounded request. An ambiguous failure must never cause a
    // second billed call. Leave room for the gateway's own response deadline.
    const signal = AbortSignal.timeout(20000);
    let data;
    try {
      const response = await request(target.url, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
        body: JSON.stringify({
          model: target.model,
          messages: [
            { role: instructionRole(target), content: instruction },
            { role: "user", content: text.trim() },
          ],
          max_tokens: 768,
          temperature: 0.2,
        }),
      });
      if (!response.ok || response.redirected) throw Error();
      data = await response.json();
      signal.throwIfAborted();
    } catch {
      if (signal.aborted)
        throw new UserError(504, "本次问答超时，未自动重试。");
      throw new UserError(502, "问答服务暂时不可用，未自动重试。");
    }
    const choice = data?.choices?.[0],
      message = choice?.message;
    check(
      data?.model === target.model &&
        choice?.finish_reason === "stop" &&
        (!message?.role || message.role === "assistant") &&
        !message?.tool_calls &&
        !message?.function_call &&
        !message?.refusal &&
        safe(message?.content, 12000, token, detectSensitiveLeak),
      "模型未返回可显示的完整回答。",
      502,
    );
    return message.content.trim();
  };
}
