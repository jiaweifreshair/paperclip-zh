// One process owns the synthetic Sa-Token sessions. Each service resolves the
// token afresh. No HTTP port, user data, static login credential, or token file.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { registerOrganizationLogin } from "../../../server/src/jeecg/organization-login.mjs";
import { projectTaskMember } from "../../../../Nuphos/apps/backend/src/jeecg/nuphos-service.mjs";
import { desktop } from "../../../../Nuphos/apps/desktop/electron/managed/panel-harness.mjs";

const cp = process.env.JEECG_LIVE_CP;
assert.ok(cp && process.env.JEECG_TEST_FIXTURES);
const java = spawn("java", ["-cp", cp, "LiveSessionContract"], {
  stdio: ["pipe", "pipe", "inherit"],
  env: {
    PATH: process.env.PATH,
    JAVA_HOME: process.env.JAVA_HOME,
    LANG: "en_US.UTF-8",
  },
});
const finished = once(java, "exit");
const lines = createInterface({ input: java.stdout })[Symbol.asyncIterator]();
let waiting = Promise.resolve();
function native(path, args = {}) {
  waiting = waiting.then(async () => {
    java.stdin.write(JSON.stringify({ path, ...args }) + "\n");
    const line = await lines.next();
    assert.ok(!line.done, "The native login process stopped prematurely");
    return JSON.parse(line.value);
  });
  return waiting;
}
const { start, run, pg, db, login, studio } =
  await import("../../../../ontology-studio/tests/jeecg-harness.mjs");
const issuer = process.env.JEECG_URL;
const tenant = 71;
const company = () => ({ company: process.env.ZM_COMPANY_ID, prefix: "HHL" });
process.env.ZM_ORIGIN = "https://org.example.org";
process.env.ZM_LOGIN_POLICY = "jeecg";
globalThis.fetch = async (url, init) => {
  const path = url.slice(issuer.length);
  assert.ok(url.startsWith(issuer + "/"));
  assert.equal(init.redirect, "error");
  assert.equal(init.headers["X-Tenant-Id"], String(tenant));
  if (path.startsWith("/sys/randomImage/") || path === "/sys/login") {
    assert.equal(init.headers["X-Version"], "v3");
    assert.equal(init.headers["X-Access-Token"], undefined);
    if (path === "/sys/login") {
      assert.equal(init.method, "POST");
      return Response.json(await native(path, { form: JSON.parse(init.body) }));
    }
    assert.equal(init.method, "GET");
    assert.match(path, /^\/sys\/randomImage\/[a-f0-9]{32}$/);
    return Response.json(await native(path));
  }
  assert.equal(init.method ?? "GET", path === "/sys/logout" ? "POST" : "GET");
  const token = init.headers["X-Access-Token"];
  assert.ok(token && !url.includes(token));
  const result = await native(path, { token, tenant });
  return Response.json(result, { status: result.code === 401 ? 401 : 200 });
};
const routes = new Map();
const mount = routes.set.bind(routes);
const auth = registerOrganizationLogin(
  { all: mount, post: mount },
  {
    issuer,
    tenant,
    appOrigin: process.env.ZM_ORIGIN,
    directoryOrigin: login,
    deviceProjection: projectTaskMember,
    local: false,
    company,
    bind(d) {
      assert.equal(d.admin, true);
      return { ...company(), id: "jeecg:" + d.me.id };
    },
  },
);
const session = "/organization/session",
  approval = "/organization/device/approve",
  device = "/organization/device/:operation";
const cookies = new Map();
async function board(path, body, token, partition = "browser", operation) {
  const origin = operation
    ? undefined
    : path === session || path === approval
      ? login
      : process.env.ZM_ORIGIN;
  const req = {
    method: "POST",
    headers: { cookie: cookies.get(partition) },
    body,
    params: { operation },
    is: (type) => type === "application/json",
    get: (key) => (key === "Origin" ? origin : token),
  };
  let status = 200;
  let response;
  const res = {
    set() {},
    status(code) {
      status = code;
      return this;
    },
    end() {
      response = new Response(null, { status });
    },
    json(data) {
      response = Response.json(data, { status });
    },
    cookie(name, value, opts) {
      assert.ok(opts.secure && opts.httpOnly && opts.sameSite === "strict");
      cookies.set(partition, name + "=" + value);
    },
    clearCookie() {
      cookies.delete(partition);
    },
  };
  await routes.get(path)(req, res, (err) => {
    assert.ok(
      [400, 401, 403, 410].includes(err.status),
      "Unexpected board error",
    );
    response = new Response(null, { status: err.status });
  });
  return response;
}
let partition;
const app = await desktop((operation, init, _browser, profile) => {
  assert.equal(init.credentials, "include");
  partition = profile;
  const endpoint = ["captcha", "login"].includes(operation)
    ? "/organization/device/" + operation
    : device;
  return board(endpoint, JSON.parse(init.body), null, profile, operation);
});
async function signIn(account) {
  const issued = await native("/sys/login", { account });
  assert.ok(issued.success && issued.token, "Expected Jeecg sign-in");
  return issued.token;
}
async function enterStudio(token, status = 200) {
  return run(
    session,
    "POST",
    status,
    { origin: login, "x-access-token": token },
    { tenant },
  );
}
async function form(username) {
  const { password } = await native("fixture", { account: username });
  return { username, password, captcha: "a2b3" };
}
async function directDesktop(account = "bravo", expected = "p2") {
  const browserOpens = app.browser.length;
  assert.equal((await app.invoke("captcha")).state, "captcha");
  const reply = await app.invoke("signIn", undefined, await form(account));
  assert.equal(reply.state, "ready");
  assert.equal(app.browser.length, browserOpens);
  assert.equal(app.views.size, 1);
  const req = { headers: { cookie: cookies.get(partition) } };
  const current = await auth.currentSession(req);
  assert.equal(current.directory.me.id, expected);
  assert.equal(current.session.board, null);
  assert.equal(current.directory.admin, false);
  assert.deepEqual(current.directory.people, [current.directory.me]);
  assert.deepEqual(current.directory.administrators, []);
  return req;
}
async function directWeb(account, tasks = false) {
  const base = tasks ? "/organization/tasks/" : "/organization/";
  const jar = tasks ? "web-tasks" : "web-board";
  const { checkKey } = await (
    await board(base + "captcha", {}, null, jar)
  ).json();
  const reply = await board(
    base + "login",
    { ...(await form(account)), checkKey },
    null,
    jar,
  );
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { ok: true, prefix: "HHL" });
  return { headers: { cookie: cookies.get(jar) }, nuphosWeb: tasks };
}
async function directStudio(account) {
  const own = { origin: studio };
  const result = await run("/organization/captcha", "POST", 200, own);
  const { checkKey } = JSON.parse(result.data);
  const reply = await run("/organization/login", "POST", 200, own, {
    ...(await form(account)),
    checkKey,
  });
  assert.deepEqual(JSON.parse(reply.data), { ok: true });
}
async function expectEnded(req) {
  await app.focus();
  assert.equal(app.views.size, 0);
  assert.equal(app.notifications.at(-1), "organization:tasks-ended");
  await assert.rejects(auth.currentSession(req), { status: 401 });
  await run("/api/state", "GET", 401);
}
try {
  await start();
  assert.equal((await app.invoke("policy")).state, "jeecg");
  assert.equal((await app.invoke("begin")).state, "disabled");
  assert.equal((await app.invoke("captcha")).state, "captcha");
  const invalid = { ...(await form("bravo")), password: "incorrect" };
  assert.equal(
    (await app.invoke("signIn", undefined, invalid)).state,
    "invalid",
  );
  assert.equal(app.views.size, 0);
  await directStudio("alpha");
  const webBoard = await directWeb("delta");
  const webTasks = await directWeb("delta", true);
  const desktopAdmin = await directDesktop("delta", "p4");
  assert.equal((await auth.currentSession(webBoard)).directory.admin, true);
  assert.equal((await auth.currentSession(webTasks)).directory.admin, false);
  await auth.logout(webTasks, { clearCookie() {}, json() {} });
  await assert.rejects(auth.currentSession(webTasks), { status: 401 });
  assert.equal(
    (await auth.currentSession(desktopAdmin)).directory.admin,
    false,
  );
  await app.invoke("close");
  await assert.rejects(auth.currentSession(desktopAdmin), { status: 401 });
  assert.equal((await auth.currentSession(webBoard)).directory.admin, true);
  await auth.logout(webBoard, { clearCookie() {}, json() {} });
  await run("/api/state");
  await run("/api/access/signout", "POST", 200, { origin: studio });
  await run("/api/state", "GET", 401);
  console.log(
    "OK independent native form logins and logout on all four application surfaces",
  );
  const denied = await native("/sys/login", {
    account: "bravo",
    incorrect: true,
  });
  assert.ok(!denied.success && !denied.token);
  console.log("OK wrong password produces no session");
  const owner = await signIn("alpha");
  await enterStudio(owner);
  assert.equal(
    JSON.parse((await run("/api/state")).data).access.current.key,
    "owner",
  );
  assert.equal((await board(session, { tenant }, owner)).status, 403);
  const admin = await signIn("delta");
  assert.equal((await board(session, { tenant }, admin)).status, 200);
  const adminRequest = { headers: { cookie: cookies.get("browser") } };
  assert.equal((await auth.currentSession(adminRequest)).directory.me.id, "p4");
  const deviceAdmin = await directDesktop("delta", "p4");
  assert.equal((await auth.currentSession(adminRequest)).directory.admin, true);
  await app.invoke("close");
  await assert.rejects(auth.currentSession(deviceAdmin), { status: 401 });
  assert.equal((await auth.currentSession(adminRequest)).directory.admin, true);
  console.log(
    "OK desktop cannot inherit board privileges or sign out its browser",
  );
  await enterStudio(admin, 403);
  await auth.logout(adminRequest, {
    clearCookie() {
      cookies.delete("browser");
    },
    json() {},
  });
  assert.equal((await board(session, { tenant }, admin)).status, 401);
  console.log(
    "OK distinct application admins and native logout from Paperclip",
  );
  const { managed, project } =
    await import("../../../../ontology-studio/integrations/jeecg/identity.ts");
  let staff = await signIn("bravo");
  const identity = project(
    managed,
    await native("/zhimai/directory/studio", { token: staff, tenant }),
  );
  const [row] =
    await db`select policy from access_versions where space='studio'`;
  row.policy.mappings.push({ member: identity.user.key, profiles: ["viewer"] });
  await db`update access_versions set policy=${db.json(row.policy)} where space='studio'`;
  assert.equal((await board(session, { tenant }, staff)).status, 403);
  await enterStudio(staff);
  assert.equal(
    JSON.parse((await run("/api/state")).data).access.current.key,
    "viewer",
  );
  await run("/api/org/overview", "POST", 403, { origin: studio });
  let req = await directDesktop();
  await native("membership", { enabled: false });
  await expectEnded(req);
  assert.equal(
    (await native("/sys/login", { account: "bravo" })).success,
    false,
  );
  await native("membership", { enabled: true });
  await run("/api/state", "GET", 401);
  await assert.rejects(auth.currentSession(req), { status: 401 });
  console.log(
    "OK disabled employee denied by all services, restoration cannot reopen closed sessions",
  );
  staff = await signIn("bravo");
  await enterStudio(staff);
  req = await directDesktop();
  await native("membership", { tenant: 72 });
  await expectEnded(req);
  await native("membership", { tenant: 71 });
  await run("/api/state", "GET", 401);
  console.log("OK organization switch invalidates both employee views");
  staff = await signIn("bravo");
  await enterStudio(staff);
  req = await directDesktop();
  await app.invoke("close");
  await assert.rejects(auth.currentSession(req), { status: 401 });
  await run("/api/state");
  console.log("OK disconnect removes only the device session");
  // Legacy pairing explicitly shares the portal token. Unlike independent
  // logins, central logout must close both views on the next request.
  delete process.env.ZM_LOGIN_POLICY;
  const { code } = await app.invoke("begin");
  assert.equal(code.length, 10);
  assert.equal((await app.invoke("claim")).state, "pending");
  await app.invoke("login");
  assert.equal(app.browser.at(-1), login + "/");
  assert.equal((await board(approval, { tenant, code }, staff)).status, 200);
  assert.equal((await app.invoke("claim")).state, "ready");
  req = { headers: { cookie: cookies.get(partition) } };
  assert.equal((await auth.currentSession(req)).directory.me.id, "p2");
  assert.equal((await native("/sys/logout", { token: staff })).success, true);
  await assert.rejects(auth.currentSession(req), { status: 401 });
  await run("/api/state", "GET", 401);
  await app.invoke("close");
  process.env.ZM_LOGIN_POLICY = "jeecg";
  await enterStudio(staff, 401);
  assert.equal((await board(session, { tenant }, staff)).status, 401);
  console.log(
    "OK central logout invalidates the live token across all consumers",
  );
  staff = await signIn("bravo");
  await enterStudio(staff);
  await directDesktop();
  await app.invoke("close");
  await run("/api/access/signout", "POST", 200, { origin: studio });
  await run("/api/state", "GET", 401);
  console.log(
    "OK fresh Jeecg login restores access and Studio signout closes the local session",
  );
} finally {
  await app.invoke("close");
  java.stdin.end();
  const [code] = await finished;
  await pg.close();
  assert.equal(code, 0);
}
process.exit(0);
