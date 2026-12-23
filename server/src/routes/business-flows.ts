import { Router, type Request } from "express";
import { z } from "zod";
import { issues, type Db } from "@paperclipai/db";
import { and, count, eq, isNotNull, isNull, notInArray, desc } from "drizzle-orm";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { registerFlowActivity } from "./business-flow-activity.js";
import { validate } from "../middleware/validate.js";
import { installSchema, policySchema, listPlans, publishPlans, updatePolicy } from "../services/business-flows.js";

function scope(req: Request) {
  assertBoard(req);
  const companyId = z.string().uuid().parse(req.params.companyId);
  assertCompanyAccess(req, companyId);
  return companyId;
}
export function businessFlowRoutes(db: Db) {
  const router = Router();
  router.get("/companies/:companyId/business-flows", async (req, res) => {
    res.set("Cache-Control", "no-store").json(await listPlans(db, scope(req)));
  });
  // An isolated trial can inspect its registry but cannot connect to the
  // daily knowledge service or publish the daily organization's policies.
  if (!process.env.PAPERCLIP_LOCAL_KNOWLEDGE_ORIGIN) return router;
  registerFlowActivity(router, db, scope);
  // An issue stays on its agent across changes of incumbent. Do not send
  // private issue bodies or a paginated approximation of the handover count.
  router.get("/companies/:companyId/business-flows/open-work", async (req, res) => {
    const companyId = scope(req);
    const active = and(eq(issues.companyId, companyId), isNotNull(issues.assigneeAgentId),
      isNull(issues.hiddenAt), eq(issues.scope, "board"), eq(issues.visibility, "open"),
      notInArray(issues.status, ["done", "cancelled"]));
    if (req.query.agentId !== undefined) {
      const agentId = z.string().uuid().parse(req.query.agentId);
      const work = await db.select({ id: issues.id, identifier: issues.identifier, status: issues.status })
        .from(issues).where(and(active, eq(issues.assigneeAgentId, agentId)))
        .orderBy(desc(issues.updatedAt), desc(issues.id)).limit(50);
      res.set("Cache-Control", "no-store").json({ companyId, agentId, work });
      return;
    }
    const seats = await db.select({ agentId: issues.assigneeAgentId, open: count() })
      .from(issues).where(active)
      .groupBy(issues.assigneeAgentId);
    res.set("Cache-Control", "no-store").json({ companyId, seats });
  });
  router.post("/companies/:companyId/business-flows/install", validate(installSchema), async (req, res) => {
    const companyId = scope(req);
    await publishPlans(db, companyId, req.actor.userId ?? "board", req.body);
    res.json(await listPlans(db, companyId));
  });
  router.patch("/companies/:companyId/business-flows/:id", validate(policySchema), async (req, res) => {
    const companyId = scope(req);
    await updatePolicy(db, companyId, req.actor.userId ?? "board", z.string().uuid().parse(req.params.id), req.body);
    res.json(await listPlans(db, companyId));
  });
  return router;
}
