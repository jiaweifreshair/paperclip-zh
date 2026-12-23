import { randomBytes } from "node:crypto";
import { companies, heartbeatRuns, type Db } from "@paperclipai/db";
import { and, eq } from "drizzle-orm";
import type { Request, Router } from "express";
import { z } from "zod";
import { agentRunWritesRevoked } from "../agent-run-cancellation.js";
import { logActivity } from "../services/activity-log.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";

const question = z.string().trim().min(1).max(4000);
export const knowledgeRequest = z.union([
  z.object({ mode: z.literal("flow") }).strict(),
  z.object({ mode: z.literal("search"), query: z.string().trim().max(160) }).strict(),
  z.object({ mode: z.literal("recall"), question }).strict(),
  z.object({ mode: z.enum(["ask", "remember", "update"]), question,
    id: z.string().uuid(), rev: z.number().int().positive() }).strict(),
]);

// A call exists only while its signed agent request is live. The knowledge
// service claims the exact request once. No agent JWT, board login, arbitrary
// callback URL or caller-selected actor crosses this boundary.
export function registerAgentKnowledge(
  router: Router, db: Db, isAllowed: (req: Request) => Promise<boolean>,
) {
  const target = process.env.PAPERCLIP_LOCAL_KNOWLEDGE_ORIGIN;
  if (process.env.PAPERCLIP_DEPLOYMENT_MODE !== "local_trusted" ||
    !target || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(target)) return;

  type Call = {
    request: Request;
    command: z.infer<typeof knowledgeRequest>;
    claimed: boolean;
    signal: AbortSignal;
  };
  const pending = new Map<string, Call>();

  router.get("/agents/me/knowledge-context", async (req, res) => {
    res.set("Cache-Control", "no-store");
    assertBoard(req);
    const ticket = req.header("authorization") ?? "";
    const call = pending.get(ticket);
    const claim = req.header("x-knowledge-phase") === "claim";
    if (req.actor.source !== "local_implicit" || !call || call.signal.aborted || claim === call.claimed) {
      res.status(403).json({ error: "No active knowledge request" });
      return;
    }
    if (claim) call.claimed = true;
    const { agentId, companyId, runId } = call.request.actor;
    if (!companyId || !agentId || !runId) {
      res.status(403).json({ error: "Missing agent run" });
      return;
    }
    assertCompanyAccess(req, companyId);
    assertCompanyAccess(call.request, companyId);
    const [run] = await db.select({ status: heartbeatRuns.status, resultJson: heartbeatRuns.resultJson,
      startedAt: heartbeatRuns.startedAt }).from(heartbeatRuns)
      .innerJoin(companies, eq(companies.id, heartbeatRuns.companyId))
      .where(and(eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.id, runId),
        eq(heartbeatRuns.agentId, agentId), eq(companies.status, "active")));
    if (!run?.startedAt || run.status !== "running" || agentRunWritesRevoked(run)
      || !await isAllowed(call.request) || call.signal.aborted || !pending.has(ticket)) {
      res.status(403).json({ error: "Inactive or restricted agent run" });
      return;
    }
    res.json({ companyId, agentId, runId, startedAt: run.startedAt, ...(claim ? { command: call.command } : {}) });
  });

  router.post("/agents/me/knowledge", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { agentId, companyId, runId, keyScope, source, type } = req.actor;
    if (type !== "agent" || source !== "agent_jwt" || keyScope?.kind !== "standard"
      || !agentId || !companyId || !runId) {
      res.status(403).json({ error: "A signed standard agent run is required" });
      return;
    }
    assertCompanyAccess(req, companyId);
    const input = knowledgeRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Invalid knowledge command" });
      return;
    }
    const ticket = "Knowledge " + randomBytes(32).toString("hex");
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(95000)]);
    res.once("close", () => abort.abort());
    const call = { request: req, command: input.data, claimed: false, signal };
    pending.set(ticket, call);
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(target + "/internal/paperclip/knowledge", {
        method: "POST", redirect: "error", signal, headers: { authorization: ticket },
      });
      body = await response.json();
      if (response.ok && !call.claimed) throw new Error("Knowledge request not claimed");
    } catch {
      res.status(502).json({ error: "Knowledge service unavailable. Check the current revision before retrying." });
      return;
    } finally {
      pending.delete(ticket);
    }
    if (response.ok && (input.data.mode === "remember" || input.data.mode === "update")) {
      await logActivity(db, {
        companyId, actorType: "agent", actorId: agentId, agentId, runId,
        action: "agent.knowledge_" + input.data.mode, entityType: "agent", entityId: agentId,
        details: { previousRevision: input.data.rev },
      });
    }
    res.status(response.status).json(body);
  });
}
