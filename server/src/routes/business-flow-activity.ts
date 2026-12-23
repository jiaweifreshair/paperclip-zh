import { randomBytes } from "node:crypto";
import { companies, type Db } from "@paperclipai/db";
import { and, eq } from "drizzle-orm";
import type { Request, Router } from "express";
import { forbidden, notFound } from "../errors.js";
import { readBusinessActivity } from "../services/business-flow-activity.js";

// The board can only request a projection from its paired local knowledge
// service. No user-supplied endpoint, team, command or identity is forwarded.
export function registerFlowActivity(
  router: Router, db: Db, scope: (req: Request) => string,
) {
  const target = process.env.PAPERCLIP_LOCAL_KNOWLEDGE_ORIGIN;
  if (process.env.PAPERCLIP_DEPLOYMENT_MODE !== "local_trusted" ||
      !target || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(target)) return;

  type Ticket = { companyId: string; claimed: boolean; signal: AbortSignal };
  const pending = new Map<string, Ticket>();
  function localBoard(req: Request) {
    const companyId = scope(req);
    if (req.actor.source !== "local_implicit") throw forbidden();
    return companyId;
  }

  // The knowledge service independently resolves its paired board and company,
  // then claims the random capability once while that board request is alive.
  router.get("/companies/:companyId/business-flows/activity-context", (req, res) => {
    res.set("Cache-Control", "no-store");
    const companyId = localBoard(req);
    const claim = pending.get(req.header("authorization") ?? "");
    if (!claim || claim.companyId !== companyId || claim.claimed || claim.signal.aborted) throw forbidden();
    claim.claimed = true;
    res.json({ companyId });
  });

  router.get("/companies/:companyId/business-flows/activity", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const companyId = localBoard(req);
    const [company] = await db.select({ id: companies.id }).from(companies)
      .where(and(eq(companies.id, companyId), eq(companies.status, "active")));
    if (!company) throw notFound();
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]);
    res.once("close", () => abort.abort());
    const ticket = "FlowActivity " + randomBytes(32).toString("hex");
    const claim = { companyId, claimed: false, signal };
    pending.set(ticket, claim);
    let result: unknown;
    try {
      const response = await fetch(target + "/internal/paperclip/flow-activity", {
        method: "POST", redirect: "error", headers: { authorization: ticket }, signal,
      });
      if (!response.ok || !claim.claimed) {
        await response.body?.cancel();
        res.status(response.status === 403 ? 403 : 502).json({ error: "组织协作数据暂不可用" });
        return;
      }
      result = await response.json();
    } catch {
      res.status(502).json({ error: "暂时无法连接智脉" });
      return;
    } finally {
      pending.delete(ticket);
    }
    res.json(await readBusinessActivity(db, companyId, result));
  });
}
