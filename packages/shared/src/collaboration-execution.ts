import { z } from "zod";

// Only references to server-approved endpoints. Credentials never travel with an Agent.
export const collaborationExecutionSchema = z
  .object({
    runner: z.enum(["statistics", "model"]),
    tool: z.enum(["none", "comparison", "audit", "summary"]),
    precision: z.number().int().min(0).max(4).optional(),
    model: z
      .string()
      .regex(/^[a-zA-Z0-9_./:-]{1,120}$/)
      .optional(),
    temperature: z.number().min(0).max(2).optional(),
    timeoutSec: z.number().int().min(3).max(90).optional(),
    maxTokens: z.number().int().min(32).max(4096).optional(),
    instructions: z.string().trim().max(2000).optional(),
    knowledge: z.string().trim().max(3000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.runner === "model" && !value.model) {
      ctx.addIssue({ code: "custom", path: ["model"], message: "请选择已接入的模型" });
    }
    if (
      value.runner === "statistics" &&
      (value.tool === "none" || value.model || value.instructions || value.knowledge)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["tool"],
        message: "本机计算需要指定工具，指令和知识仅适用于模型",
      });
    }
  });
export type CollaborationExecution = z.infer<typeof collaborationExecutionSchema>;
export const collaborationToolNames = {
  comparison: "销量对比",
  audit: "财务复算",
  summary: "经营汇总",
  none: "仅模型推理",
} as const;
export type CollaborationCatalog = {
  fallback: "statistics" | "model" | null;
  models: { id: string; model: string; provider: string }[];
};
