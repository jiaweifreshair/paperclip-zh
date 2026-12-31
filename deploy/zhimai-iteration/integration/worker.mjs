// Real Zhimai worker, SQL migrations, governance, flow engine and event ledger.
// The board transport, authenticated test member and issue callbacks are local.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { compileProject, team } from "../workflow.mjs";

const root = new URL("../../../", import.meta.url);
const plugin = new URL("packages/plugins/plugin-zhimai-org/", root);
const namespace = "plugin_zhimai_org_52870edbee";

async function loadWorker() {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL?.startsWith(plugin.href)) {
        if (name === "@paperclipai/plugin-sdk")
          return {
            url: new URL("./sdk.mjs", import.meta.url).href,
            shortCircuit: true,
          };
        if (name.startsWith(".") && name.endsWith(".js"))
          return next(name.slice(0, -3) + ".ts", context);
      }
      return next(name, context);
    },
  });
  try {
    return (await import(new URL("src/worker.ts", plugin))).default;
  } finally {
    hooks.deregister();
  }
}
const worker = await loadWorker();

async function database(pg) {
  await pg.exec(`
    CREATE SCHEMA ${namespace};
    CREATE TABLE companies(id uuid PRIMARY KEY);
    CREATE TABLE agents(id uuid PRIMARY KEY, company_id uuid REFERENCES companies(id));
    CREATE TABLE issues(id uuid PRIMARY KEY, company_id uuid REFERENCES companies(id));
  `);
  const migrations = new URL("migrations/", plugin);
  for (const file of (await readdir(migrations)).sort()) {
    if (file.endsWith(".sql"))
      await pg.exec(await readFile(new URL(file, migrations), "utf8"));
  }
  return {
    namespace,
    query: async (sql, params) => (await pg.query(sql, params)).rows,
    execute: async (sql, params) => ({
      rowCount: (await pg.query(sql, params)).affectedRows,
    }),
    executeAtomic: (writes) =>
      pg.transaction(async (tx) => {
        for (const { sql, params } of writes)
          assert.equal((await tx.query(sql, params)).affectedRows, 1);
      }),
  };
}

function issuesFor(db, companyId, memberId) {
  const issues = new Map(),
    cards = [],
    wakeups = [];
  function issue(id, company) {
    assert.equal(company, companyId);
    assert(issues.has(id));
    return issues.get(id);
  }
  const handlers = {
    async create(input) {
      assert.equal(input.companyId, companyId);
      const id = randomUUID();
      await db.execute("INSERT INTO issues VALUES ($1,$2)", [id, companyId]);
      issues.set(id, { ...input, id });
      return { id };
    },
    async update(id, patch, company) {
      return Object.assign(issue(id, company), patch);
    },
    async requestWakeup(id, company) {
      const current = issue(id, company);
      assert.equal(current.status, "in_progress");
      wakeups.push(current.assigneeAgentId);
    },
    async requestConfirmation(id, { idempotencyKey }, company) {
      assert.equal(issue(id, company).status, "in_review");
      assert(!cards.some((c) => c.idempotencyKey === idempotencyKey));
      const card = {
        id: randomUUID(),
        idempotencyKey,
        issueId: id,
        companyId,
        status: "pending",
        kind: "request_confirmation",
      };
      cards.push(card);
      return card;
    },
    async listInteractions(id, company) {
      issue(id, company);
      return cards.filter((c) => c.issueId === id);
    },
    async respondInteraction(id, key, { action, actorUserId }, company) {
      issue(id, company);
      assert.equal(actorUserId, memberId);
      const interaction = cards.find((c) => c.issueId === id && c.id === key);
      assert.equal(interaction.status, "pending");
      interaction.status = action === "accept" ? "accepted" : "rejected";
      return { interaction };
    },
  };
  return { handlers, cards, wakeups, issues };
}

export async function fixture(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.waitReady;
  const db = await database(pg);
  const companyId = randomUUID(),
    memberId = randomUUID(),
    projectId = randomUUID();
  const env = {
    PAPERCLIP_URL: "https://fixture.invalid",
    PAPERCLIP_TOKEN: randomUUID(),
    PAPERCLIP_COMPANY_ID: companyId,
    PAPERCLIP_PROJECT_ID: projectId,
    PAPERCLIP_TEST_ROOT: fileURLToPath(root),
    PAPERCLIP_ENABLE_WRITES: "1",
    PAPERCLIP_ENABLE_DECISIONS: "1",
  };
  const compiled = compileProject({
    projectId,
    workspaceId: randomUUID(),
    agents: Object.fromEntries(
      team.roleBindings.map((b) => [b.role, randomUUID()]),
    ),
  });
  const { bindings, pack, roles } = compiled;
  const { handlers, cards, wakeups, issues } = issuesFor(
    db,
    companyId,
    memberId,
  );
  const registry = () => ({
    register(key, fn) {
      this[key] = fn;
    },
  });
  const actions = registry(),
    data = registry();
  const unused = { register() {} };
  const registered = new Map();
  await worker.definition.setup({
    manifest: { id: "zhimai.plugin-org" },
    db,
    issues: handlers,
    actions,
    data,
    tools: {
      register(key, _description, handler) {
        registered.set(key, handler);
      },
    },
    jobs: unused,
    activity: { async log() {} },
  });
  const actor = (userId) => ({
    companyId,
    actor: { type: "user", companyId, userId },
  });
  const admin = actor(randomUUID()),
    member = actor(memberId);
  const setup = (key, params) => actions[key]({ ...params, companyId }, admin);
  await db.execute("INSERT INTO companies VALUES ($1)", [companyId]);
  await setup("admin-bootstrap", { __hostBoardIsCompanyAdmin: true });
  for (const { agentId, roleKey } of bindings) {
    await db.execute("INSERT INTO agents VALUES ($1,$2)", [agentId, companyId]);
    await setup("identity-register", {
      agentId,
      roleKey,
      displayName: roles[roleKey],
    });
    await setup("member-role-set", {
      roleKey,
      userId: memberId,
      action: "grant",
    });
  }
  assert.equal((await setup("flow-install", pack)).installed.length, 1);
  const transport = async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, env.PAPERCLIP_URL);
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer " + env.PAPERCLIP_TOKEN,
    );
    if (target.pathname === "/api/cli-auth/me") {
      assert.equal(init.method, "GET");
      return Response.json({ userId: memberId, companyIds: [companyId] });
    }
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    assert.equal(body.companyId, companyId);
    const [, channel, key] = target.pathname.match(
      /^\/api\/plugins\/zhimai\.plugin-org\/(actions|data)\/([a-z-]+)$/,
    );
    const { __hostBoardIsCompanyAdmin: ignored, ...params } = body.params;
    const scoped = { ...params, companyId };
    try {
      const value =
        channel === "data"
          ? await data[key](scoped)
          : await actions[key](scoped, member);
      return Response.json({ data: value });
    } catch (err) {
      t.diagnostic(key + " failed: " + err.message);
      return Response.json({ message: err.message }, { status: 502 });
    }
  };
  return {
    env,
    transport,
    scope: { companyId, projectId },
    memberId,
    bindings,
    issues,
    cards,
    wakeups,
    async readAsAgent(caseId, issueId, agentId) {
      const result = await registered.get("zhimai_flow_read")(
        { caseId },
        { companyId, issueId, agentId, runId: randomUUID() },
      );
      assert(!result.error, result.error);
      return result.data;
    },
    saveDocument: (params) => setup("source-save", params),
    events: async () =>
      (await data.events({ companyId, afterSeq: 0, limit: 200 })).events,
  };
}
