import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { registeredChatInfo } from "./model-chat.mjs";
import { organizationChatAccess } from "./model-chat-access.mjs";

const companyId = randomUUID(), agentId = randomUUID();
const target = {
  provider: "97api", model: "example-model", keyEnv: "EXAMPLE_TOKEN",
  url: "https://example.invalid/v1/chat/completions",
};
const options = {
  company: companyId, agent: agentId, target, token: "test-only",
  sensitive: (text) => text.startsWith("sk-"),
};
const registered = registeredChatInfo(options);
const auth = {
  directory: { admin: true },
  session: { board: { id: randomUUID(), company: companyId }, scope: { company: companyId } },
};
const status = { get: () => undefined, body: { companyId } };
const path = `/api/companies/${companyId}/chats/${agentId}`;
const ensure = {
  ...status, method: "POST", path, originalUrl: path,
  is: type => type === "application/json", body: {},
};

function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    ATTACH ':memory:' AS public;
    ATTACH ':memory:' AS org;
    CREATE TABLE public.companies(id, status);
    CREATE TABLE public.agents(id, company_id, role, status, lifecycle_state,
      lifecycle_holds, adapter_type, adapter_config);
    CREATE TABLE org.org_identities(company_id, agent_id, role_key, status, owned_by_company);
  `);
  db.prepare("INSERT INTO public.companies VALUES (?, 'active')").run(companyId);
  db.prepare("INSERT INTO public.agents VALUES (?, ?, 'general', 'idle', 'ready', '[]', 'process', ?)")
    .run(agentId, companyId, JSON.stringify({ organizationChat: agentId, private: "test-only" }));
  db.prepare("INSERT INTO org.org_identities VALUES (?, ?, 'general', 'active', true)").run(companyId, agentId);
  db.exec("PRAGMA query_only = ON");
  const sql = { unsafe: (query, [company, agent]) => db.prepare(query).all({ 1: company, 2: agent }) };
  return { access: organizationChatAccess(sql, "org", registered), db };
}

test("registered chat discovery exposes public identifiers only, with no provider call", async (t) => {
  const expected = { companyId, agentId, provider: "97api", model: "example-model" };
  assert.deepEqual(registered, expected);
  for (const label of [target.url, target.keyEnv, options.token, "alias/EXAMPLE_TOKEN", "alias/test-only", "sk-sample"]) {
    for (const field of ["provider", "model"]) {
      assert.equal(registeredChatInfo({ ...options, target: { ...target, [field]: label } }), null);
    }
  }
  assert.equal(registeredChatInfo({ ...options, token: " " }), null);
  const { access } = setup(t);
  assert.deepEqual(await access.status(status, auth), expected);
  assert.equal(await access.isEnsure(ensure, auth), true);
});

test("missing adapter or another company's adapter is unavailable without looking up an agent", async () => {
  for (const binding of [null, { ...registered, companyId: randomUUID() }]) {
    const access = organizationChatAccess(null, "org", binding);
    assert.deepEqual(await access.status(status, auth), { companyId, agentId: null });
    assert.equal(await access.isEnsure(ensure, auth), false);
  }
});

test("discovery and ensure require the current administrator's board session", async () => {
  const access = organizationChatAccess(null, "org", registered);
  for (const [req, current] of [
    [{ nuphosWeb: true }, auth], [{ get: () => "Bearer other" }, auth], [{}, {}],
    [{}, { ...auth, directory: { admin: false } }],
    [{}, { ...auth, session: { ...auth.session, board: null } }],
    [{}, { ...auth, session: { ...auth.session, scope: { company: randomUUID() } } }],
  ]) {
    await assert.rejects(access.status({ ...status, ...req }, current), { status: 403 });
    assert.equal(await access.isEnsure({ ...ensure, ...req }, current), false);
  }
  for (const body of [undefined, {}, { companyId: randomUUID() }, { companyId, agentId }]) {
    await assert.rejects(access.status({ ...status, body }, auth), { status: 403 });
  }
});

test("only the exact empty JSON POST for the configured agent can reach native ensure", async () => {
  const access = organizationChatAccess(null, "org", registered);
  for (const url of [
    path.replace(companyId, randomUUID()), path.replace(agentId, randomUUID()),
    path + "/onboarding", path + "/onboarding/greeting", path + "/",
    path + "?send=1", path.replace(agentId, "general"), path.replace("api", "nuphos-api"),
  ]) {
    assert.equal(await access.isEnsure({ ...ensure, path: url, originalUrl: url }, auth), false);
  }
  for (const patch of [
    { method: "GET" }, { method: "PATCH" }, { method: "DELETE" }, { is: () => false },
    { body: [] }, { body: undefined }, { body: "x" }, { body: { send: true } },
  ]) assert.equal(await access.isEnsure({ ...ensure, ...patch }, auth), false);
});

test("live changes to the organization, role or adapter invalidate both paths", async (t) => {
  const { db, access } = setup(t);
  for (const change of [
    "public.companies SET status='archived'", "org.org_identities SET status='inactive'",
    "org.org_identities SET owned_by_company=false", "org.org_identities SET role_key='other'",
    "org.org_identities SET company_id='other'", "public.agents SET company_id='other'",
    "public.agents SET role='other'", "public.agents SET status='paused'",
    "public.agents SET lifecycle_state='pausing'", "public.agents SET lifecycle_holds='[\"setup\"]'",
    "public.agents SET adapter_type='other'", "public.agents SET adapter_config='{}'",
    "public.agents SET adapter_config='{\"organizationChat\":\"other\"}'",
  ]) {
    db.exec(`PRAGMA query_only=OFF; BEGIN; UPDATE ${change}; PRAGMA query_only=ON;`);
    assert.deepEqual(await access.status(status, auth), { companyId, agentId: null }, change);
    assert.equal(await access.isEnsure(ensure, auth), false, change);
    db.exec("ROLLBACK");
  }
});
