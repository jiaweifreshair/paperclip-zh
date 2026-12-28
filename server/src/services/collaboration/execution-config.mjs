import { createHash } from "node:crypto";
import { z } from "zod";
import { collaborationExecutionSchema } from "@paperclipai/shared/collaboration-execution";
import { detectSensitiveLeak } from "../../../../packages/plugins/plugin-zhimai-org/src/flows/engine.ts";

const id = z.string().regex(/^[a-zA-Z0-9_./:-]{1,120}$/);
const endpoint = z
  .object({
    id,
    model: id,
    provider: id,
    url: z
      .string()
      .url()
      .refine((value) => {
        const u = new URL(value);
        return (
          !u.username &&
          !u.password &&
          (u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "127.0.0.1"))
        );
      }),
    keyEnv: z
      .string()
      .regex(/^[A-Z_][A-Z0-9_]*$/)
      .optional(),
    inputCentsPerMillion: z.number().finite().nonnegative().optional(),
    outputCentsPerMillion: z.number().finite().nonnegative().optional(),
  })
  .strict();

function models(env) {
  try {
    const entries = env.ZM_MODEL_CATALOG
      ? JSON.parse(env.ZM_MODEL_CATALOG)
      : env.ZM_MODEL && env.ZM_MODEL_URL
        ? [
            {
              id: env.ZM_MODEL,
              model: env.ZM_MODEL,
              url: env.ZM_MODEL_URL,
              provider: "default",
              ...(env.ZM_MODEL_KEY ? { keyEnv: "ZM_MODEL_KEY" } : {}),
            },
          ]
        : [];
    const list = z.array(endpoint).max(100).parse(entries);
    if (new Set(list.map((item) => item.id)).size !== list.length) throw Error();
    return list;
  } catch {
    throw Error("尚未配置有效的模型目录，请检查服务配置。");
  }
}

export function catalog(env = process.env) {
  return {
    fallback: ["model", "statistics"].includes(env.ZM_RUNNER) ? env.ZM_RUNNER : null,
    models: models(env).map(({ id, provider, model }) => ({ id, provider, model })),
  };
}

export function resolveExecution(member, lead, env) {
  if (member.budget > 0 && Number(member.spent) >= member.budget)
    throw Error("当前岗位已达到月度预算。");
  const defaults =
    env.ZM_RUNNER === "model" || member.nativeModel
      ? { runner: "model", model: member.nativeModel || env.ZM_MODEL, tool: "none" }
      : {
          runner: env.ZM_RUNNER,
          tool: lead ? "summary" : member.role === "finance" ? "audit" : "comparison",
        };
  const parsed = collaborationExecutionSchema.safeParse(member.execution ?? defaults);
  if (!parsed.success) throw Error("尚未配置有效的岗位执行方式。");
  const config = { precision: 1, ...parsed.data };
  const identity = [member.name, member.title, member.capabilities].filter(Boolean).join(" · ");
  if (
    [identity, config.instructions, config.knowledge].some(
      (text) => text && detectSensitiveLeak(text),
    )
  )
    throw Error("请检查岗位指令和参考资料，仅使用脱敏内容。");
  let target;
  if (config.runner === "model") {
    target = models(env).find((item) => item.id === config.model);
    if (!target || (target.keyEnv && !env[target.keyEnv]))
      throw Error("尚未配置此岗位指定的模型或服务凭据。");
    config.temperature ??= 0.2;
    config.maxTokens ??= 768;
    config.timeoutSec ??= 45;
  }
  // Only stable, non-secret *identifiers* form part of a receipt. Never include env, URL or prompt.
  const version = createHash("sha256")
    .update(
      JSON.stringify([
        identity,
        member.agent,
        member.role,
        Object.entries(config).sort(([a], [b]) => a.localeCompare(b)),
        target?.model,
        target?.provider,
      ]),
    )
    .digest("hex")
    .slice(0, 12);
  return { config, target, version, identity };
}

export function modelUsage(response, target) {
  const inputTokens = response.usage?.prompt_tokens,
    outputTokens = response.usage?.completion_tokens;
  const counted = [inputTokens, outputTokens].every(
    (v) => Number.isSafeInteger(v) && v >= 0 && v <= 2147483647,
  );
  const priced =
    counted &&
    target.inputCentsPerMillion !== undefined &&
    target.outputCentsPerMillion !== undefined;
  return {
    provider: target.provider,
    model: target.model,
    ...(counted ? { inputTokens, outputTokens } : {}),
    costStatus: priced ? "estimated" : "unpriced",
    costCents: priced
      ? Number(
          (
            (inputTokens * target.inputCentsPerMillion +
              outputTokens * target.outputCentsPerMillion) /
            1e6
          ).toFixed(7),
        )
      : 0,
  };
}
