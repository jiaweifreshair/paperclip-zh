// One-time operator command. Run --check first with the same environment as the board.
// --apply consumes only the pending General draft. Never unlock a paused employee.
import { createRequire } from "node:module";
import { createDb } from "@paperclipai/db";
import { sql } from "drizzle-orm";
import { withAccountingTransaction } from "../services/accounting-transaction.ts";
import { requestAgentHireInTransaction } from "../services/agent-lifecycle.ts";
import { executeTeam } from "../services/collaboration/runner.mjs";
import { ns } from "../services/collaboration/routing.mjs";
import { enableModelChat } from "./model-chat.mjs";

const env = process.env;
const { ZM_COMPANY_ID: company, ZM_CHAT_AGENT: id, ZM_CHAT_MODEL: model } = env;
const execution = { runner: "model", tool: "none", model, maxTokens: 2048, timeoutSec: 45, temperature: 0.2 };
let step = "config";
const requireOk = condition => { if (!condition) throw Error("guard"); };

async function main(mode) {
  requireOk(["--check", "--apply"].includes(mode) && company && id && model);
  const pg = createRequire(new URL("../../../packages/db/package.json", import.meta.url))("postgres")(env.DATABASE_URL, {max: 2});
  step = "adapter";
  await enableModelChat(pg, env);
  const db = createDb(env.DATABASE_URL);
  const schema = sql.identifier(ns);
  const setup = async (tx, publications) => {
    step = "draft";
    const [draft] = await tx.execute(sql`
      select a.*, c.require_board_approval_for_new_agents as approval
      from public.agents a join public.companies c on c.id=a.company_id
      where c.status='active' and a.company_id=${company} and a.id=${id}
      and a.role='general' and a.name='General' for update of a`);
    requireOk(draft?.approval === false && draft.status === "paused" &&
      draft.lifecycle_state === "paused" && draft.pause_reason === "setup" &&
      JSON.stringify(draft.lifecycle_holds) === '["setup"]' &&
      draft.metadata?.setupAdapterPending === true && draft.created_by_user_id &&
      !draft.adapter_config?.command && !draft.runtime_config?.collaboration && !draft.reports_to);
    step = "identity";
    const taken = await tx.execute(sql`select id from ${schema}.org_identities
      where company_id=${company} and (role_key='general' or agent_id=${id})`);
    requireOk(!taken.length);
    if (mode === "--check") return;
    step = "hire";
    const runtime = draft.runtime_config;
    const agent = await requestAgentHireInTransaction(tx, publications, company, {
      id, name: draft.name, role: draft.role, status: "idle",
      metadata: { ...draft.metadata, setupAdapterPending: false },
      adapterType: "process", adapterConfig: { organizationChat: id },
      runtimeConfig: { ...runtime, collaboration: execution,
        heartbeat: { ...runtime?.heartbeat, enabled: false, wakeOnAssignment: true } },
      budgetMonthlyCents: draft.budget_monthly_cents,
    }, {setupAgentId: id, runnerResolved: true, responsibleUserId: draft.created_by_user_id});
    step = "profile";
    requireOk(agent.id === id && agent.companyId === company &&
      agent.adapterConfig.organizationChat === id && agent.runtimeConfig.collaboration.model === model);
    step = "register";
    await tx.execute(sql`insert into ${schema}.org_identities
      (id,company_id,role_key,display_name,agent_id,status,owned_by_company)
      values(gen_random_uuid(),${company},'general','通用',${id},'active',true)`);
    step = "event";
    await tx.execute(sql`insert into ${schema}.company_events(company_id,event_type,entity_type,entity_id,payload)
      values (${company},'collaboration.model.configured','agent',${id},${JSON.stringify({model, role:"general"})}::text::jsonb)`);
  };
  await withAccountingTransaction(db, company, setup);
  if (mode === "--check") {
    step = "inference";
    const [result] = await executeTeam({
      goal: "虚构练习，120 个积分换 6 份礼物。平均每份多少积分？请只写算式。",
      notes: [], leadRole: "general", members: [{role:"general",name:"通用",agent:id,execution}],
    });
    const {provider, model: served, durationMs, inputTokens, outputTokens} = result.receipt;
    step = "answer";
    requireOk(result.runner === "model" && /\b20\b/.test(result.text) && inputTokens > 0 && outputTokens > 0);
    console.log("BOARD check", provider, served, durationMs, inputTokens, outputTokens, "answer=20");
  } else console.log("BOARD submitted");
}
main(process.argv[2]).then(() => process.exit(0), e => {
  const label = String(e.code ?? e.cause?.code ?? e.name);
  console.log("BOARD failed", step, /^[A-Za-z0-9_]{1,30}$/.test(label) ? label : "unknown");
  process.exit(1);
});
