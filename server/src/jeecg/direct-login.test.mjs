import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { registerOrganizationLogin } from "./organization-login.mjs";
import { projectTaskMember } from "../../../../Nuphos/apps/backend/src/jeecg/nuphos-service.mjs";

const issuer = "http://127.0.0.1:18080/jeecg-boot";
const appOrigin = "https://board.example.org";
const credentials = {
  username: "admin",
  password: "synthetic",
  captcha: "b5Z3",
};
const board = "/organization/";
const tasks = board + "tasks/";
const device = board + "device/";
function setup() {
  const actions = new Map(),
    mount = actions.set.bind(actions);
  const tokens = new Map();
  let last = 0;
  const auth = registerOrganizationLogin(
    { post: mount, all: mount },
    {
      appOrigin,
      directoryOrigin: "https://login.example.org",
      issuer,
      tenant: 71,
      local: false,
      deviceProjection: projectTaskMember,
      company: () => ({ company: "company", prefix: "ZM" }),
      bind: () => ({ company: "company", prefix: "ZM", id: "board" }),
      async request(url, init) {
        if (url.startsWith(issuer + "/sys/randomImage/"))
          return Response.json({
            success: true,
            result: "data:image/jpg;base64,YWJj",
          });
        if (url === issuer + "/sys/login") {
          const { username, password } = JSON.parse(init.body);
          if (password !== credentials.password)
            return Response.json({ success: false });
          const token = "issued-" + ++last;
          tokens.set(token, username);
          return Response.json({
            success: true,
            result: { token, userInfo: { loginTenantId: 71 } },
          });
        }
        const token = init.headers["X-Access-Token"];
        if (url === issuer + "/sys/logout")
          return Response.json({ success: tokens.delete(token) });
        assert.equal(url, issuer + "/zhimai/directory");
        const id = tokens.get(token);
        const admin = id === "admin";
        const me = { id, departments: ["ours"] };
        return Response.json({
          success: !!id,
          result: {
            tenant: 71,
            me,
            admin,
            people: [me, { id: "other" }],
            administrators: ["admin"],
          },
        });
      },
    },
  );
  async function send(path, body = {}, origin = appOrigin) {
    const result = {};
    const req = {
      headers: {},
      body,
      get: (k) => (k === "Origin" ? origin : null),
      is: (t) => t === "application/json",
    };
    await actions.get(path)(
      req,
      {
        json(value) {
          result.body = value;
        },
        cookie(k, v, opts) {
          assert.ok(opts.httpOnly && opts.secure && opts.sameSite === "strict");
          result.cookie = k + "=" + v;
        },
      },
      (e) => {
        throw e;
      },
    );
    return result;
  }
  async function login(prefix, form = credentials, origin = appOrigin) {
    const {
      body: { checkKey },
    } = await send(prefix + "captcha", {}, origin);
    return send(prefix + "login", { ...form, checkKey }, origin);
  }
  return { auth, tokens, send, login };
}

test("a single browser can use Paperclip and Nuphos independently", async () => {
  const { auth, login, tokens } = setup();
  const a = await login(board),
    b = await login(tasks);
  assert.deepEqual(a.body, { ok: true, prefix: "ZM" });
  assert.deepEqual(b.body, a.body);
  assert.match(a.cookie, /^__Host-zm_org=/);
  assert.match(b.cookie, /^__Host-zm_tasks=/);
  const headers = { cookie: a.cookie + "; " + b.cookie };
  const profile = await auth.currentSession({ headers, nuphosWeb: true });
  assert.equal(profile.session.board, null);
  assert.equal(profile.directory.admin, false);
  assert.deepEqual(profile.directory.people, [profile.directory.me]);
  assert.equal(
    (await auth.currentSession({ headers })).session.board.id,
    "board",
  );
  await auth.logout(
    { headers, nuphosWeb: true },
    { clearCookie() {}, json() {} },
  );
  assert.equal(tokens.size, 1);
  assert.equal(
    await auth.currentSession({ headers, nuphosWeb: true }, true),
    null,
  );
  assert.ok((await auth.currentSession({ headers })).directory.admin);
});

test("desktop requests cannot open board sessions, even for a collaboration administrator", async () => {
  const { auth, login, send, tokens } = setup();
  await assert.rejects(send(device + "captcha"), { status: 403 });
  await assert.rejects(send(board + "captcha", {}, null), { status: 403 });
  await assert.rejects(
    send(tasks + "captcha", {}, "https://other.example.org"),
    { status: 403 },
  );
  const { cookie } = await login(device, credentials, null);
  const current = await auth.currentSession({ headers: { cookie } });
  assert.equal(current.session.board, null);
  assert.equal(current.directory.admin, false);
  tokens.clear();
  assert.equal(await auth.currentSession({ headers: { cookie } }, true), null);
});

test("no board access for a member and no unused token on authorization failure", async () => {
  const { login, tokens } = setup();
  await assert.rejects(login(board, { ...credentials, username: "staff" }), {
    status: 403,
  });
  await assert.rejects(login(tasks, { ...credentials, password: "wrong" }), {
    status: 401,
  });
  assert.equal(tokens.size, 0);
  assert.ok((await login(tasks, { ...credentials, username: "staff" })).cookie);
});

test("each branded login form gets a fresh captcha on retry and stays in the app", async () => {
  for (const app of ["board", "tasks"]) {
    const { send } = setup();
    const listeners = {},
      paths = [],
      redirects = [];
    const elements = {
      username: {},
      password: { focus() {} },
      captcha: { focus() {} },
    };
    const form = {
      elements,
      addEventListener: (name, fn) => {
        listeners[name] = fn;
      },
      reset() {},
    };
    const button = {
      addEventListener() {},
      querySelector() {
        return {};
      },
    };
    const dom = { form, "#refresh": button, "#submit": {}, "#notice": {} };
    const script = readFileSync(
      new URL("./sign-in.mjs", import.meta.url),
      "utf8",
    );
    runInNewContext(script, {
      document: { body: { dataset: { app } }, querySelector: (s) => dom[s] },
      AbortSignal,
      location: { replace: (v) => redirects.push(v) },
      fetch: async (path, init) => {
        paths.push(path);
        assert.equal(init.method, "POST");
        assert.equal(init.credentials, "same-origin");
        try {
          return Response.json((await send(path, JSON.parse(init.body))).body);
        } catch (e) {
          return Response.json({ error: e.message }, { status: e.status });
        }
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    for (const password of ["wrong", credentials.password]) {
      for (const [k, v] of Object.entries({ ...credentials, password }))
        elements[k].value = v;
      await listeners.submit({ preventDefault() {} });
    }
    const base = app === "tasks" ? tasks : board;
    assert.deepEqual(
      paths,
      ["captcha", "login", "captcha", "login"].map((v) => base + v),
    );
    assert.deepEqual(redirects, [
      app === "tasks" ? "/nuphos.html" : "/ZM/dashboard",
    ]);
  }
});
