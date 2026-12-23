import { installSchema, plan, policySchema } from "./business-flow-schemas.js";
export { installSchema, policySchema } from "./business-flow-schemas.js";
import { and, asc, eq, like } from "drizzle-orm";
import type { z } from "zod";
import { agents, companies, workflows, type Db } from "@paperclipai/db";
import { conflict, notFound, unprocessable } from "../errors.js";
import { persistActivity, publishActivity, type ActivityPublication } from "./activity-log.js";

// Keep typed, non-executable plans in the company's workflow registry. Only
// policy fields may change after publication, never a gate, role or skill.
export const planPrefix = "zhimai-business-flow/v1\n";
type Plan = z.infer<typeof plan>;
const encode = (p: Plan) => planPrefix + JSON.stringify(p);
function decode(row: typeof workflows.$inferSelect) {
  const data = plan.parse(JSON.parse(row.prompt.slice(planPrefix.length)));
  if (row.name !== data.name) throw conflict("流程名称与发布版本不一致");
  return data;
}
async function registry(db: Db, companyId: string, lock = false) {
  const company = db.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId));
  if (!(await (lock ? company.for("update") : company)).length) throw notFound("未找到该组织");
  return db.select().from(workflows)
    .where(and(eq(workflows.companyId, companyId), like(workflows.prompt, planPrefix + "%")))
    .orderBy(asc(workflows.createdAt), asc(workflows.id));
}
async function roster(db: Db, companyId: string) {
  return new Map((await db.select({ id: agents.id, name: agents.name, status: agents.status })
    .from(agents).where(eq(agents.companyId, companyId))).map(a => [a.id, a]));
}
export async function listPlans(db: Db, companyId: string) {
  const rows = await registry(db, companyId);
  const seats = await roster(db, companyId);
  return { companyId, plans: rows.map(row => {
    const p = decode(row);
    const blocked = [...new Set(p.steps.filter(s => {
      const a = seats.get(s.agentId);
      return !a || !["idle", "active", "running"].includes(a.status);
    }).map(s => s.roleName))];
    return { ...p, id: row.id, updatedAt: row.updatedAt, blocked };
  }) };
}

export async function publishPlans(db: Db, companyId: string, actorId: string, input: z.infer<typeof installSchema>) {
  const events = await db.transaction(async tr => {
    const tx = tr as unknown as Db;
    const existing = await registry(tx, companyId, true);
    if (existing.length) {
      const current = existing.map(decode);
      if (current.length === input.plans.length && input.plans.every(d => current.some(p =>
        p.scene === d.scene && p.version === input.version &&
        encode(p) === encode({ ...d, version: input.version, rev: p.rev, enabled: p.enabled, requireSource: p.requireSource }))))
        return [];
      throw conflict("组织已有发布版本，不能覆盖");
    }
    // Keep private naming conventions out of the public distribution.
    // Never take these constraints from a client's installation request.
    const organization = process.env.PAPERCLIP_BUSINESS_ROLE_NAMESPACE?.trim();
    const namespace = process.env.PAPERCLIP_BUSINESS_SKILL_NAMESPACE?.trim();
    if (!organization || !namespace || !/^[a-z][a-z-]{0,63}$/.test(namespace))
      throw unprocessable("请先配置组织的岗位和技能前缀");
    const seats = await roster(tx, companyId);
    const roles = new Map<string,string>();
    const seen = new Set<string>();
    const events: ActivityPublication[] = [];
    for (const definition of input.plans) {
      if (seen.has(definition.scene) || new Set(definition.steps.map(s => s.code)).size !== definition.steps.length)
        throw unprocessable("流程或步骤重复");
      seen.add(definition.scene);
      for (const s of definition.steps) {
        const a = seats.get(s.agentId);
        if (!a || a.name !== organization + " · " + s.roleName
          || !s.skill.startsWith(namespace + "-") || s.skill.length > namespace.length + 65 || !["idle", "active", "running"].includes(a.status)
          || (roles.has(s.role) && roles.get(s.role) !== a.id)) throw unprocessable("岗位归属或状态异常");
        roles.set(s.role, a.id);
      }
      const prompt = encode({ ...definition, version: input.version, rev: 1, enabled: true, requireSource: false });
      const [row] = await tx.insert(workflows).values({ companyId, name: definition.name, prompt, createdByUserId: actorId }).returning();
      const { publication } = await persistActivity(tx, {
        companyId, actorType: "user", actorId, action: "workflow.published", entityType: "workflow", entityId: row!.id,
        details: { version: input.version, scene: definition.scene, steps: definition.steps.length },
      });
      events.push(publication);
    }
    return events;
  });
  for (const event of events) publishActivity(event);
}

export async function updatePolicy(db: Db, companyId: string, actorId: string, id: string, input: z.infer<typeof policySchema>) {
  const event = await db.transaction(async tr => {
    const tx = tr as unknown as Db;
    const existing = (await registry(tx, companyId, true)).find(row => row.id === id);
    if (!existing) throw notFound("未找到已发布的流程");
    const p = decode(existing);
    if (p.rev !== input.rev) throw conflict("策略版本已变化，请刷新");
    if (p.enabled === input.enabled && p.requireSource === input.requireSource) return;
    const next = { ...p, ...input, rev: p.rev + 1 };
    const [changed] = await tx.update(workflows).set({ prompt: encode(next), updatedAt: new Date() })
      .where(and(eq(workflows.companyId, companyId), eq(workflows.id, id), eq(workflows.prompt, existing.prompt))).returning();
    if (!changed) throw conflict("策略已被更新");
    const { publication } = await persistActivity(tx, {
      companyId, actorType: "user", actorId, action: "workflow.policy_updated", entityType: "workflow", entityId: id,
      details: { scene: p.scene, rev: next.rev, enabled: next.enabled, requireSource: next.requireSource },
    });
    return publication;
  });
  if (event) publishActivity(event);
}
