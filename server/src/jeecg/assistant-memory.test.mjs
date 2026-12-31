import test from "node:test";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { principal, personalStore } from "./assistant-memory.mjs";
import { setupAssistant, localCall } from "./assistant-gateway.mjs";
import { createServer } from "node:http";
import { once } from "node:events";

function database() {
  const rows = new Map();
  return {
    rows,
    begin: async (fn) =>
      fn({
        unsafe: async (q, [owner, body]) => {
          assert.match(owner, /^[0-9a-f]{64}$/);
          if (q.startsWith("insert") && !rows.has(owner))
            rows.set(owner, { revision: 0, events: [], memories: [] });
          if (q.startsWith("select"))
            return [{ snapshot: structuredClone(rows.get(owner)) }];
          if (q.startsWith("update")) {
            // postgres.js serializes jsonb parameters. Binding an already serialized
            // payload directly to ::jsonb stores a scalar and violates the DB check.
            const value = JSON.parse(
              q.includes("$2::jsonb") ? JSON.stringify(body) : body,
            );
            assert.equal(typeof value, "object");
            assert.ok(Array.isArray(value.memories));
            rows.set(owner, value);
          }
        },
      }),
  };
}

test("tenant and directory isolate owners, independent of board privileges and device sessions", () => {
  const ctx = {
    memberId: "j",
    companyId: randomUUID(),
    issuer: "https://auth.invalid",
    tenant: 1001,
  };
  assert.equal(
    principal(ctx),
    principal({ ...ctx, sessionId: "other", userId: "ignored" }),
  );
  for (const patch of [
    { memberId: "J" },
    { issuer: "https://other.invalid" },
    { companyId: randomUUID() },
    { tenant: 1002 },
  ])
    assert.notEqual(principal(ctx), principal({ ...ctx, ...patch }));
});

test("JSON round trip across device sessions, default off and no client-supplied identity", async (t) => {
  const company = randomUUID(),
    sql = database();
  const config = {
    sql,
    env: {
      ZM_COMPANY_ID: company,
      ZM_ASSISTANT_MEMBER: "pilot",
      ZM_ASSISTANT_PYTHON: "/nonexistent",
    },
    issuer: "https://login.invalid",
    tenant: 1001,
  };
  const a = setupAssistant(config);
  t.after(a.close);
  const call = (input, id = "pilot", auth = false) =>
    a.handle({
      session: { id, sessionId: randomUUID(), scope: { company } },
      directory: { me: { id }, tenant: config.tenant, admin: false },
      req: { get: () => (auth ? "blocked" : null) },
      input: { companyId: company, view: "client", ...input },
    });
  const home = { action: "home" };
  assert.deepEqual(
    await setupAssistant({ ...config, env: {} }).handle({ input: home }),
    { enabled: false },
  );
  assert.deepEqual(await call(home, "other"), { enabled: false });
  assert.equal(sql.rows.size, 0);
  const eventId = randomUUID();
  await call({ action: "remember", text: "验收先复现问题", eventId });
  const switched = await call(home);
  assert.equal(switched.memories[0].id, eventId);
  assert.equal(switched.canDispatch, false);
  await assert.rejects(call({ ...home, memberId: "pilot" }));
  await assert.rejects(call(home, "pilot", true));
  await call({ action: "forget", id: eventId });
  assert.deepEqual((await call(home)).memories, []);
  assert.equal(sql.rows.size, 1);
  assert.ok(!JSON.stringify([...sql.rows]).includes("先复现问题"));
});

test("a busy row fails closed with no memory text in error messages", async () => {
  const store = personalStore({
    begin: async () => {
      throw Object.assign(new Error("secret payload"), { code: "55P03" });
    },
  });
  await assert.rejects(
    store("x", async () => {}),
    (e) => e.status === 409 && !String(e).includes("secret"),
  );
});

test("server re-enters only the fixed origin and sends a single board cookie, never follows redirects", async (t) => {
  const server = createServer((req, res) => {
    assert.equal(req.headers.cookie, "__Host-zm_org=test");
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.origin, "https://org.invalid");
    assert.equal(req.headers.host, "org.invalid");
    if (req.method === "POST") {
      res.writeHead(302, { location: "https://example.invalid" });
      return res.end();
    }
    res.setHeader("content-type", "application/json");
    res.end("[]");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const companyId = randomUUID();
  const call = localCall({
    companyId,
    port: server.address().port,
    origin: new URL("https://org.invalid"),
    cookie: "unrelated=private; __Host-zm_org=test; __Host-zm_tasks=employee",
  });
  assert.deepEqual(await call("companies/" + companyId + "/projects"), []);
  await assert.rejects(
    call("plugins/zhimai.plugin-org/data/governance", {
      companyId,
      params: {},
    }),
  );
});
