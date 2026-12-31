import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { createDb, startEmbeddedPostgresTestDatabase } from "@paperclipai/db";
import { budgetService } from "../services/budgets.ts";
import { configureAgentLifecycle, createAgentLifecycle, processAgentLifecycle } from "../services/agent-lifecycle.ts";
import { collaborate, ns } from "../services/collaboration/routing.mjs";
import { isAgentBudgetWrite } from "./agent-budget-access.mjs";
import { accounting } from "./execution.mjs";

// Same routing, execution and billing as the directory host. Only the model
// response is synthetic. Do not accept a connection string from the environment.
let temp, db, sql, lifecycle;
before(async () => {
  temp = await startEmbeddedPostgresTestDatabase("paperclip-organization-budget-", { localOnly: true, tcpOnly: true });
  db = createDb(temp.connectionString);
  // Drive the same lifecycle transitions as createApp without launching any external adapter.
  lifecycle = configureAgentLifecycle(db, {
    requiredPluginIds: async () => [], runHost: async () => "complete", runPlugin: async () => "complete",
  });
  const postgres = createRequire(new URL("../../../packages/db/package.json", import.meta.url))("postgres");
  sql = postgres(temp.connectionString);
  const [transport] = await sql`SELECT current_setting('listen_addresses') AS listen, current_setting('unix_socket_directories') AS sockets`;
  assert.equal(transport.listen, "127.0.0.1");
  assert.equal(transport.sockets, "");
  const migrations = new URL("../../../packages/plugins/plugin-zhimai-org/migrations/", import.meta.url);
  await sql.unsafe("CREATE SCHEMA " + ns);
  for (const file of (await readdir(migrations)).filter((f) => f.endsWith(".sql")).sort()) {
    await sql.unsafe(await readFile(new URL(file, migrations), "utf8"));
  }
});
after(async () => {
  await lifecycle?.stop();
  await sql?.end();
  await db?.$client.end();
  await temp?.cleanup();
});

async function fixture(t, scopeType = "agent") {
  const company = randomUUID(), agent = randomUUID();
  const issuer = "https://example.invalid/" + company;
  const me = { id: "operator", name: "演练运营" };
  const auth = { me, people: [me], tenant: 1, admin: true };
  const scene = "unit_creative";
  const model = "simulated";
  const api = accounting(db, company);
  const budgets = budgetService(db);
  const runtime = { collaboration: { runner: "model", tool: "none", model } };
  await sql`INSERT INTO companies (id, name, issue_prefix) VALUES (${company}, 'Budget test', ${"T" + company.slice(0, 7).toUpperCase()})`;
  await sql`INSERT INTO agents (company_id,id,name,runtime_config) VALUES (${company},${agent},'演练策划',${sql.json(runtime)})`;
  await sql.unsafe(`INSERT INTO ${ns}.jeecg_directory (company_id,issuer,tenant) VALUES ($1,$2,1)`, [company, issuer]);
  await sql.unsafe(`INSERT INTO ${ns}.org_identities (id,company_id,role_key,display_name,agent_id)
    VALUES ($1,$2,'creative','演练策划',$3)`, [randomUUID(), company, agent]);
  const { rev } = await collaborate(sql, auth, issuer, "configure", {
    scene, rev: 0, policy: { mode: "auto", owners: [me.id], reviewers: [], deciders: [], partners: [] },
  }, api);
  let calls = 0;
  return {
    company, agent,
    pause: () => createAgentLifecycle(db).pauseAgent(agent),
    resume: async () => {
      await createAgentLifecycle(db).resumeAgent(agent);
      await processAgentLifecycle(db, agent);
    },
    set: async (amount, options = {}) => {
      await budgets.upsertPolicy(company, {
        scopeType, scopeId: scopeType === "company" ? company : agent, amount, ...options,
      }, me.id);
      await processAgentLifecycle(db, agent);
    },
    dispatch: (cents, finish = "stop") => collaborate(sql, auth, issuer, "create", {
      companyId: company, requestId: randomUUID(), rev, scene, title: "仅演练，检查内容交付。",
    }, {
      ...api,
      env: { ZM_MODEL_CATALOG: JSON.stringify([{
        id: model, provider: "test", model, url: "https://example.invalid/",
        inputCentsPerMillion: 1_000_000, outputCentsPerMillion: 0,
      }]) },
      request: async () => {
        calls++;
        return Response.json({
          model, choices: [{ message: { content: "演练内容已核对。" }, finish_reason: finish }],
          usage: { prompt_tokens: cents, completion_tokens: 5 },
        });
      },
    }),
    snapshot: async (step) => {
      await processAgentLifecycle(db, agent);
      const [row] = await sql`SELECT a.status, a.lifecycle_holds AS holds, c.status AS company,
        (SELECT coalesce(sum(cost_cents),0)::float FROM cost_events WHERE company_id=c.id AND billing_code='collaboration') AS spent,
        (SELECT count(*)::int FROM budget_incidents WHERE company_id=c.id AND threshold_type='hard' AND status='open') AS incidents
        FROM agents a JOIN companies c ON a.company_id=c.id WHERE a.id=${agent}`;
      const [tasks] = await sql.unsafe(`SELECT count(*)::int AS total FROM ${ns}.collaboration_routes WHERE company_id=$1`, [company]);
      const result = { ...row, calls, tasks: tasks.total };
      t.diagnostic(JSON.stringify({ step, ...result }));
      return result;
    },
    cacheSpend: (cents) => sql`UPDATE agents SET spent_monthly_cents=${cents},
      spend_month_utc=to_char(now() at time zone 'UTC','YYYY-MM') WHERE id=${agent}`,
  };
}

function allowsBudgetWrite(company, route, body) {
  return isAgentBudgetWrite(sql, company, { method: "POST", path: `/api/companies/${company}/${route}`, body });
}

test("directory budget access follows a managed agent's real incident without changing the company limit", async (t) => {
  const f = await fixture(t);
  const other = await fixture(t);
  const budgets = budgetService(db);
  // Seed a separate company limit via the native service, outside the directory permissions.
  const companyPolicy = { scopeType: "company", scopeId: f.company, amount: 80 };
  await budgets.upsertPolicy(f.company, companyPolicy, "board-user");
  const limits = async () => {
    const [row] = await sql`SELECT c.budget_monthly_cents AS "companyLimit", p.amount AS "companyPolicy",
      a.budget_monthly_cents AS "agentLimit" FROM companies c JOIN agents a ON a.company_id=c.id
      JOIN budget_policies p ON p.company_id=c.id AND p.scope_type='company' AND p.scope_id=c.id
      WHERE c.id=${f.company} AND a.id=${f.agent}`;
    return { ...row };
  };
  const body = { scopeType: "agent", scopeId: f.agent, amount: 4 };
  assert.equal(await allowsBudgetWrite(f.company, "budgets/policies", companyPolicy), false);
  assert.equal(await allowsBudgetWrite(f.company, "budgets/policies", { ...body, scopeId: other.agent }), false);
  assert.equal(await allowsBudgetWrite(f.company, "budgets/policies", body), true);
  await budgets.upsertPolicy(f.company, body, "operator");
  await f.dispatch(4);
  assert.deepEqual(await limits(), { companyLimit: 80, companyPolicy: 80, agentLimit: 4 });
  assert.deepEqual(await f.snapshot("神经元达到上限，组织继续运行"), {
    status: "paused", holds: ["budget"], company: "active", spent: 4, incidents: 1, calls: 1, tasks: 1,
  });
  const incident = (await budgets.openIncidents(f.company)).find((i) => i.thresholdType === "hard");
  assert.equal(incident.scopeType, "agent");
  assert.equal(incident.scopeId, f.agent);
  const route = `budget-incidents/${incident.id}/resolve`;
  const decision = { action: "raise_budget_and_resume", amount: 10 };
  assert.equal(await allowsBudgetWrite(other.company, route, decision), false);
  assert.equal(await allowsBudgetWrite(f.company, route, decision), true);
  const resolved = await budgets.resolveIncident(f.company, incident.id, decision, "operator");
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.approvalStatus, "approved");
  await processAgentLifecycle(db, f.agent);
  await f.dispatch(1);
  assert.deepEqual(await limits(), { companyLimit: 80, companyPolicy: 80, agentLimit: 10 });
  assert.deepEqual(await f.snapshot("处理预算事件后恢复，组织额度保持 80"), {
    status: "idle", holds: [], company: "active", spent: 5, incidents: 0, calls: 2, tasks: 2,
  });
});

test("managed agent pauses exactly at the limit, resumes on a raise and pauses on overshoot", async (t) => {
  const f = await fixture(t);
  await f.set(10);
  await f.dispatch(3);
  const active = { status: "idle", holds: [], company: "active", spent: 3, incidents: 0, calls: 1, tasks: 1 };
  assert.deepEqual(await f.snapshot("低于上限 10"), active);
  await f.dispatch(7);
  const stopped = { status: "paused", holds: ["budget"], company: "active", spent: 10, incidents: 1, calls: 2, tasks: 2 };
  assert.deepEqual(await f.snapshot("达到上限 10"), stopped);
  await assert.rejects(f.dispatch(1), { status: 409 });
  assert.deepEqual(await f.snapshot("暂停期间再次派单"), stopped);
  await f.set(15);
  assert.deepEqual(await f.snapshot("上调至 15"), { ...active, spent: 10, calls: 2, tasks: 2 });
  await f.dispatch(6);
  await assert.rejects(f.dispatch(1), { status: 409 });
  assert.deepEqual(await f.snapshot("超限后再次派单"), { ...stopped, spent: 16, calls: 3, tasks: 3 });
  await f.set(0);
  await f.dispatch(1);
  assert.deepEqual(await f.snapshot("额度设零后派单"), { ...active, spent: 17, calls: 4, tasks: 4 });
});

test("a truncated model reply is charged to the organization even if the task rolls back", async (t) => {
  const f = await fixture(t, "company");
  await f.set(4);
  await assert.rejects(f.dispatch(5, "length"), /输出上限/);
  await assert.rejects(f.dispatch(1), { status: 403 });
  const s = await f.snapshot("组织限额 4，截断仍计费");
  assert.equal(s.company, "paused");
  assert.equal(s.spent, 5);
  assert.equal(s.incidents, 1);
  assert.equal(s.calls, 1);
  assert.equal(s.tasks, 0);
  const incident = (await budgetService(db).openIncidents(f.company)).find((i) => i.thresholdType === "hard");
  assert.equal(incident.scopeType, "company");
  assert.equal(await allowsBudgetWrite(f.company, `budget-incidents/${incident.id}/resolve`, {
    action: "raise_budget_and_resume", amount: 10,
  }), false);
  await f.set(10);
  await f.dispatch(1);
  const restored = await f.snapshot("组织额度调至 10");
  assert.equal(restored.company, "active");
  assert.equal(restored.spent, 6);
  assert.equal(restored.tasks, 1);
  assert.equal(restored.calls, 2);
});

test("a cached monthly amount cannot turn a notification-only or disabled policy into a hard stop", async (t) => {
  const f = await fixture(t);
  await f.set(3, { hardStopEnabled: false });
  await f.dispatch(4);
  await f.cacheSpend(4);
  await f.dispatch(1);
  const warned = await f.snapshot("仅提醒模式下超过额度");
  assert.equal(warned.spent, 5);
  assert.equal(warned.incidents, 0);
  await f.set(3, { hardStopEnabled: true, isActive: false });
  await f.dispatch(1);
  assert.deepEqual(await f.snapshot("只提醒及停用策略"), { status: "idle", holds: [], company: "active", spent: 6, incidents: 0, calls: 3, tasks: 3 });
});

test("raising a budget never releases an independent manual pause", async (t) => {
  const f = await fixture(t);
  await f.set(2);
  await f.dispatch(2);
  await f.pause();
  await f.set(8);
  await assert.rejects(f.dispatch(1), { status: 409 });
  const paused = await f.snapshot("提高额度后仍保留人工暂停");
  assert.deepEqual(paused.holds, ["manual"]);
  assert.equal(paused.calls, 1);
  assert.equal(paused.incidents, 0);
  await f.resume();
  await f.dispatch(1);
  const resumed = await f.snapshot("人工解除后重新派单");
  assert.equal(resumed.status, "idle");
  assert.equal(resumed.spent, 3);
  assert.equal(resumed.calls, 2);
});
