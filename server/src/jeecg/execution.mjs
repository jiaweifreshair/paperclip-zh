import { costService } from "../services/costs.ts";
import { budgetService, flushBudgetEvaluationWork } from "../services/budgets.ts";
import { check, ns } from "../services/collaboration/routing.mjs";
import { catalog, resolveExecution } from "../services/collaboration/execution-config.mjs";

// Use the board's company ledger. Model usage remains billable even if a later member fails.
export function accounting(db, company) {
  const costs = costService(db);
  const budgets = budgetService(db);
  return {
    async admit(agent) {
      const block = await budgets.getInvocationBlock(company, agent);
      check(!block, "岗位或组织预算已受限，请联系管理员。", 409);
    },
    async recordUsage(agentId, runId, usage) {
      await costs.createEvent(
        company,
        {
          agentId,
          ...usage,
          occurredAt: new Date(),
          idempotencyKey: "collaboration:" + runId,
          billingCode: "collaboration",
          billingType: usage.costStatus === "unpriced" ? "unknown" : "metered_api",
        },
        { actorType: "agent", actorId: agentId, agentId },
      );
      // The directory host mounts createApp without the standalone budget worker.
      // Evaluate committed costs even when delivery validation rolls back the task.
      await flushBudgetEvaluationWork(db, { companyId: company });
    },
  };
}

// This endpoint is mounted only after directory administrator / company checks.
export async function executionOverview(sql, company, id) {
  const [agent] = await sql`select id from public.agents where company_id=${company} and id=${id}`;
  check(agent, "未找到当前组织的神经元", 404);
  const runs = await sql.unsafe(
    `select r.case_id as id,r.phase,
    e->>'at' as at,e->>'runId' as "runId",e->>'runner' as runner,e->'receipt' as receipt,
    e->>'round' as round
    from ${ns}.collaboration_routes r cross join lateral jsonb_array_elements(r.trace) as e
    where r.company_id=$1 and e->>'id'=$2 and e ? 'runId'
    order by e->>'at' desc limit 20`,
    [company, id],
  );
  return { ...catalog(), runs };
}

export function checkExecution(body) {
  const execution = body?.runtimeConfig?.collaboration;
  if (execution === undefined) return;
  try {
    resolveExecution({ execution }, false, process.env);
  } catch (e) {
    check(false, e.message, 422);
  }
}
