import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { registerOrganizationLogin } from "./organization-login.mjs";
import { setupAssistant } from "./assistant-gateway.mjs";

function snapshots() {
  const rows = new Map();
  return {
    begin: (run) =>
      run({
        async unsafe(query, [owner, body]) {
          if (query.startsWith("insert")) {
            if (!rows.has(owner))
              rows.set(owner, { revision: 0, events: [], memories: [] });
          } else if (query.startsWith("select")) {
            return [{ snapshot: structuredClone(rows.get(owner)) }];
          } else {
            assert.match(query, /^update/);
            rows.set(owner, JSON.parse(body));
          }
        },
      }),
  };
}

function fixture(t) {
  const company = randomUUID();
  const issuer = "https://login.example.invalid";
  const appOrigin = "https://org.example.invalid";
  const tenant = 71;
  const routes = new Map();
  const mount = routes.set.bind(routes);
  const tokens = new Map();
  const revoked = new Set();
  const { currentSession } = registerOrganizationLogin(
    { all: mount, post: mount },
    {
      issuer,
      tenant,
      directoryOrigin: issuer,
      appOrigin,
      local: false,
      company: () => ({ company, prefix: "ZM" }),
      deviceProjection: (directory) => directory,
      async request(url, { headers, body }) {
        if (url.startsWith(issuer + "/sys/randomImage/"))
          return Response.json({
            success: true,
            result: "data:image/png;base64,YWJj",
          });
        if (url === issuer + "/sys/login") {
          const token = randomUUID();
          tokens.set(token, JSON.parse(body).username);
          return Response.json({
            success: true,
            result: { token, userInfo: { loginTenantId: tenant } },
          });
        }
        const token = headers["X-Access-Token"];
        if (url === issuer + "/sys/logout")
          return Response.json({ success: tokens.delete(token) });
        assert.equal(url, issuer + "/zhimai/directory");
        const id = tokens.get(token);
        return Response.json({
          success: !!id && !revoked.has(id),
          result: { tenant, admin: false, me: { id, name: "林晓" } },
        });
      },
    },
  );

  const assistant = setupAssistant({
    issuer,
    tenant,
    sql: snapshots(),
    env: {
      ZM_COMPANY_ID: company,
      ZM_ASSISTANT_ACCESS: "members",
      ZM_ASSISTANT_PYTHON: "/nonexistent",
    },
  });
  t.after(assistant.close);

  async function login(username, cookie = "", web = true) {
    const prefix = web ? "/organization/tasks/" : "/organization/device/";
    let issued;
    const send = (operation, body) =>
      routes.get(prefix + operation)(
        {
          body,
          headers: { cookie },
          is: (type) => type === "application/json",
          get: (key) => (key === "Origin" && web ? appOrigin : null),
        },
        {
          json: (value) => value,
          cookie(name, value) {
            issued = name + "=" + value;
          },
        },
        (error) => {
          throw error;
        },
      );
    const { checkKey } = await send("captcha", {});
    await send("login", {
      username,
      password: "synthetic",
      captcha: "a4Bc",
      checkKey,
    });
    assert.match(issued, web ? /^__Host-zm_tasks=/ : /^__Host-zm_org=/);
    return issued;
  }

  async function call(cookie, input = { action: "home" }, web = true) {
    // Match the two task cookie partitions used by server.mjs. Only the
    // verified organization session supplies the directory and member ID.
    const req = {
      headers: { cookie },
      nuphosWeb: web,
      get: (key) => (key === "Origin" ? appOrigin : null),
    };
    return assistant.handle({
      req,
      ...(await currentSession(req)),
      input: { companyId: company, view: "client", ...input },
    });
  }
  return { login, call, revoked };
}

const remember = (accountKey, text) => ({
  action: "remember",
  accountKey,
  text,
  eventId: randomUUID(),
});
const texts = (home) => home.memories.map((memory) => memory.text);

test("switching same-name members A → B → A rejects stale writes and keeps separate memories", async (t) => {
  const { login, call } = fixture(t);
  const a = await login("member-a");
  const first = await call(a);
  assert.ok(first.accountKey);
  assert.equal(first.memberName, "林晓");
  assert.equal(first.canDispatch, false);
  await call(a, remember(first.accountKey, "周报先列风险"));

  const b = await login("member-b", a);
  await assert.rejects(call(a), { status: 401 });
  const second = await call(b);
  assert.ok(second.accountKey);
  assert.equal(second.memberName, first.memberName);
  assert.notEqual(second.accountKey, first.accountKey);
  assert.deepEqual(texts(second), []);
  await assert.rejects(call(b, remember(undefined, "未绑定会话的草稿")), {
    status: 401,
  });
  await assert.rejects(call(b, remember(first.accountKey, "上个窗口的草稿")), {
    status: 401,
  });
  await call(b, remember(second.accountKey, "周报先列成果"));
  assert.deepEqual(texts(await call(b)), ["周报先列成果"]);

  const again = await login("member-a", b);
  await assert.rejects(call(b), { status: 401 });
  await assert.rejects(call(again, remember(first.accountKey, "旧会话草稿")), {
    status: 401,
  });
  assert.deepEqual(texts(await call(again)), ["周报先列风险"]);
  const desktop = await login("member-b", "", false);
  assert.deepEqual(texts(await call(desktop, undefined, false)), [
    "周报先列成果",
  ]);
  await assert.rejects(call(desktop), { status: 401 });
});

test("directory revocation blocks reads and writes without reviving a retired session", async (t) => {
  const { login, call, revoked } = fixture(t);
  const web = await login("member-a");
  const desktop = await login("member-a", "", false);
  const { accountKey } = await call(web);
  await call(web, remember(accountKey, "汇报要简短"));
  const client = await call(desktop, undefined, false);
  assert.deepEqual(texts(client), ["汇报要简短"]);
  revoked.add("member-a");
  await assert.rejects(call(web), { status: 401 });
  await assert.rejects(
    call(desktop, remember(client.accountKey, "不应保留"), false),
    { status: 401 },
  );
  revoked.clear();
  await assert.rejects(call(web), { status: 401 });
  await assert.rejects(call(desktop, undefined, false), { status: 401 });
  assert.deepEqual(texts(await call(await login("member-a"))), ["汇报要简短"]);
});
