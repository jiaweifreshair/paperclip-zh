import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { assistantAccess } from "./assistant-access.mjs";
import { setupAssistant, catalog } from "./assistant-gateway.mjs";

test("no implicit member rollout or shared privilege when the pilot is upgraded", () => {
  const legacy = { ZM_ASSISTANT_MEMBER: "old", ZM_ASSISTANT_DISPATCH: "1" };
  assert.equal(assistantAccess({}).mode, "off");
  assert.equal(
    assistantAccess({ ...legacy, ZM_ASSISTANT_ACCESS: "off" }).mode,
    "off",
  );
  const pilot = assistantAccess(legacy);
  assert.equal(pilot.allowed("old"), true);
  assert.equal(pilot.allowed("new"), false);
  assert.equal(pilot.dispatch("old"), true);
  const all = assistantAccess({ ...legacy, ZM_ASSISTANT_ACCESS: "members" });
  assert.equal(all.allowed("new"), true);
  assert.equal(all.allowed("*"), false);
  assert.equal(all.dispatch("new"), false);
  assert.equal(all.dispatch("old"), false);
  const list = assistantAccess({
    ...legacy,
    ZM_ASSISTANT_ACCESS: "allowlist",
    ZM_ASSISTANT_MEMBERS: '["a","b"]',
    ZM_ASSISTANT_DISPATCH_MEMBERS: '["b","old"]',
  });
  assert.equal(list.allowed("a"), true);
  assert.equal(list.dispatch("a"), false);
  assert.equal(list.dispatch("b"), true);
  assert.equal(list.dispatch("old"), false);
  for (const fields of [
    { ZM_ASSISTANT_ACCESS: "*" },
    { ZM_ASSISTANT_ACCESS: "allowlist" },
    { ZM_ASSISTANT_ACCESS: "allowlist", ZM_ASSISTANT_MEMBERS: '["*"]' },
    {
      ZM_ASSISTANT_ACCESS: "members",
      ZM_ASSISTANT_DISPATCH_MEMBERS: "everyone",
    },
  ])
    assert.throws(() => assistantAccess({ ...legacy, ...fields }));
});

test("current directory, organization and account checks precede all profile access", async (t) => {
  const company = randomUUID(),
    id = "a";
  const session = { scope: { company }, id, sessionId: randomUUID() };
  const directory = { me: { id }, tenant: 1, admin: false };
  const app = setupAssistant({
    issuer: "https://org.invalid",
    tenant: 1,
    sql: { begin: () => assert.fail("probe used the DB") },
    env: {
      ZM_ASSISTANT_ACCESS: "allowlist",
      ZM_ASSISTANT_MEMBERS: '["a"]',
      ZM_ASSISTANT_PYTHON: "/not-required",
      ZM_COMPANY_ID: company,
    },
  });
  t.after(app.close);
  const send = (input, extra = {}) =>
    app.handle({
      req: { get: () => null },
      session,
      directory,
      input,
      ...extra,
    });
  const probe = { action: "availability" };
  const { enabled, accountKey } = await send(probe);
  assert.ok(enabled && accountKey);
  await assert.rejects(
    send(probe, { directory: { ...directory, tenant: 2 } }),
    { status: 401 },
  );
  await assert.rejects(send(probe, { session: { ...session, id: "b" } }), {
    status: 401,
  });
  assert.deepEqual(
    await send(probe, {
      session: { ...session, scope: { company: randomUUID() } },
    }),
    { enabled: false },
  );
  const other = {
    session: { ...session, id: "b" },
    directory: { ...directory, me: { id: "b" } },
  };
  assert.deepEqual(await send({ action: "home" }, other), { enabled: false });
  await assert.rejects(
    send({ action: "forget", id: randomUUID(), accountKey }, other),
    { status: 403 },
  );
  for (const data of [
    { action: "profile", name: "", style: "standard" },
    { action: "profile", name: "ok", style: "admin" },
    {
      action: "plan",
      projectId: randomUUID(),
      text: "一个虚构的需求",
      scenario: "deploy",
      sourceIds: [],
    },
    { action: "setTask", id: randomUUID(), status: "release", revision: 1 },
    { action: "removeTask", id: randomUUID(), revision: -1 },
    { action: "home", owner: "a" },
  ])
    await assert.rejects(send({ ...data, accountKey }), { status: 422 });
});

test("catalog uses host permissions and explicit project IDs across organizations", async () => {
  const companyId = randomUUID(),
    userId = "board",
    id = randomUUID(),
    sourceId = randomUUID();
  const visible = {
    companyId,
    id,
    name: "零售试验组",
    archivedAt: null,
    status: "planned",
  };
  const call = async (path) =>
    path.endsWith("/projects")
      ? [
          visible,
          { ...visible, id: randomUUID(), pausedAt: 1 },
          { ...visible, companyId: randomUUID() },
        ]
      : { data: { admins: [], feishuSources: [] } };
  const ctx = { companyId, userId, call, knowledge: { [id]: [sourceId] } };
  const list = await catalog(ctx);
  assert.equal(list.length, 2);
  assert.equal(list[0].personal, true);
  assert.equal(list[1].id, id);
  assert.deepEqual(list[1].knowledge, [sourceId]);
  assert.equal((await catalog({ ...ctx, pilot: true })).length, 1);
  assert.equal((await catalog({ ...ctx, userId: null })).length, 1);
});
