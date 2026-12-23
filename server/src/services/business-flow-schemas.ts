import { z } from "zod";

const label = z.string().min(1).max(140);
const step = z.strictObject({
  code: z.string().regex(/^[A-T]\d{2}$/), name: label,
  mode: z.enum(["gate", "compute", "draft"]),
  role: z.string().regex(/^[a-z-]{1,40}$/), roleName: label,
  agentId: z.string().uuid(), skill: z.string().regex(/^[a-z][a-z-]{0,63}-[a-z-]{1,64}$/),
  input: z.string().max(500), output: z.string().max(500), check: z.string().max(500),
  review: z.boolean(),
}).refine(s => s.mode !== "gate" || s.review);
const definition = z.strictObject({
  scene: z.string().regex(/^[a-z][a-z-]{0,39}$/), name: label,
  detail: z.string().max(600), steps: z.array(step).min(1).max(100),
});
const version = z.string().regex(/^[a-f0-9]{64}$/);
export const installSchema = z.strictObject({ version, plans: z.array(definition).min(1).max(32) });
export const policySchema = z.strictObject({
  rev: z.number().int().min(1), enabled: z.boolean(), requireSource: z.boolean(),
});
export const plan = definition.extend({ version, ...policySchema.shape });
