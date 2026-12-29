import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { registerOrganizationLogin } from "./organization-login.mjs";

const directoryOrigin = "https://login.example.org";
const issuer = "http://127.0.0.1:18080/jeecg-boot";
const tenant = 71;
const session = "/organization/session";
const approve = "/organization/device/approve";
const device = "/organization/device/:operation";

function fixture(deviceProjection) {
  // Optionally consume the JSON emitted by the Java NativeLoginContract.
  const data = (name) => {
    if (process.env.JEECG_TEST_FIXTURES)
      return JSON.parse(
        readFileSync(
          join(process.env.JEECG_TEST_FIXTURES, name + ".json"),
          "utf8",
        ),
      );
    const admin = name === "board";
    return {
      success: name !== "revoked",
      result: { tenant, admin, me: { id: admin ? "p4" : "p2" } },
    };
  };
  const routes = new Map();
  const mount = routes.set.bind(routes);
  const state = { company: "A", enabled: true, offline: false, logout: 0 };
  const scope = () => ({ company: state.company, prefix: "EX" });
  const auth = registerOrganizationLogin(
    { all: mount, post: mount },
    {
      directoryOrigin,
      deviceProjection,
      issuer,
      tenant,
      local: false,
      company: scope,
      bind: async (d) => {
        assert.equal(d.admin, true);
        return { ...scope(), id: "jeecg:" + d.me.id };
      },
      request: async (url, options) => {
        assert.equal(options.redirect, "error");
        assert.equal(options.headers["X-Tenant-Id"], "71");
        const token = options.headers["X-Access-Token"];
        if (url === issuer + "/sys/logout") {
          assert.equal(options.method, "POST");
          state.logout++;
          return Response.json({ success: true });
        }
        assert.equal(url, issuer + "/zhimai/directory");
        if (state.offline) return new Response(null, { status: 503 });
        return Response.json(
          data(
            state.enabled && ["board", "staff"].includes(token)
              ? token
              : "revoked",
          ),
        );
      },
    },
  );
  async function send(
    path,
    body,
    token,
    operation,
    origin = directoryOrigin,
    method = "POST",
  ) {
    const req = {
      headers: {},
      method,
      body,
      params: { operation },
      is: (mime) => mime === "application/json",
      get: (k) => (k === "Origin" ? (operation ? null : origin) : token),
    };
    const result = { status: 200 };
    const res = {
      set: (headers) => {
        result.headers = headers;
      },
      status(n) {
        result.status = n;
        return this;
      },
      end() {},
      json: (value) => {
        result.body = value;
      },
      cookie(name, value, opts) {
        assert.equal(name, "__Host-zm_org");
        assert.ok(opts.httpOnly && opts.secure && opts.sameSite === "strict");
        result.cookie = name + "=" + value;
      },
    };
    await routes.get(path)(req, res, (err) => {
      throw err;
    });
    return result;
  }
  const read = (cookie) => auth.currentSession({ headers: { cookie } });
  return { send, read, state, auth };
}

test("only the pinned login page and selected tenant can open the board", async () => {
  const { send, read, state, auth } = fixture();
  const cors = await send(session, {}, null, null, directoryOrigin, "OPTIONS");
  assert.equal(cors.status, 204);
  assert.equal(cors.headers["Access-Control-Allow-Origin"], directoryOrigin);
  await assert.rejects(
    send(session, { tenant }, "board", null, "https://other.example.org"),
    { status: 403 },
  );
  await assert.rejects(send(session, { tenant: 72 }, "board"), { status: 403 });
  await assert.rejects(send(session, { tenant }, "staff"), { status: 403 });
  await assert.rejects(send(session, { tenant }, "missing"), { status: 401 });
  const { cookie, body } = await send(session, { tenant }, "board");
  assert.deepEqual(body, { ok: true, prefix: "EX" });
  assert.equal((await read(cookie)).directory.admin, true);
  await assert.rejects(read(cookie + "; " + cookie), { status: 401 });
  let cleared = false;
  await auth.logout(
    { headers: { cookie } },
    {
      clearCookie() {
        cleared = true;
      },
      json() {},
    },
  );
  assert.ok(cleared && state.logout === 1);
  await assert.rejects(read(cookie), { status: 401 });
});

test("employee pairing is one-time and approval requires the same live identity", async () => {
  const { send, read, state } = fixture();
  const start = () => send(device, {}, null, "start").then((r) => r.body);
  const claim = (key) => send(device, { key }, null, "claim");
  const { code, key, expiresIn } = await start();
  assert.equal(expiresIn, 180);
  assert.equal((await claim(key)).status, 202);
  await assert.rejects(send(approve, { tenant, code }, "board"), {
    status: 403,
  });
  await assert.rejects(send(approve, { tenant: 72, code }, "staff"), {
    status: 403,
  });
  await send(approve, { tenant, code }, "staff");
  const r = await claim(key);
  assert.equal((await read(r.cookie)).session.board, null);
  await assert.rejects(claim(key), { status: 410 });
  const next = await start();
  await send(approve, { tenant, code: next.code }, "staff");
  state.enabled = false;
  await assert.rejects(claim(next.key), { status: 401 });
  state.enabled = true;
  await assert.rejects(claim(next.key), { status: 410 });
});

test("an outage blocks access, revocation or changed company permanently drops the session", async () => {
  const { send, read, state } = fixture();
  for (const change of [{ enabled: false }, { company: "B" }]) {
    const { cookie } = await send(session, { tenant }, "board");
    state.offline = true;
    await assert.rejects(read(cookie), { status: 503 });
    state.offline = false;
    assert.ok(await read(cookie));
    Object.assign(state, change);
    await assert.rejects(read(cookie), { status: 401 });
    Object.assign(state, { enabled: true, company: "A" });
    await assert.rejects(read(cookie), { status: 401 });
  }
});

test("an administrator's Nuphos device gets only personal task authority", async () => {
  // Keep this unit test independent of another checkout. The integrated
  // live-session suite also exercises the actual Nuphos backend policy.
  const projectTaskMember = ({ tenant, me }) => ({
    tenant, me, admin: false, people: [me], administrators: [],
  });
  const { send, read, state } = fixture(projectTaskMember);
  const browser = await send(session, { tenant }, "board");
  const { code, key } = (await send(device, {}, null, "start")).body;
  await send(approve, { tenant, code }, "board");
  const desktop = await send(device, { key }, null, "claim");
  const account = await read(desktop.cookie);
  assert.equal(account.session.board, null);
  assert.equal(account.directory.admin, false);
  assert.deepEqual(account.directory.people, [account.directory.me]);
  assert.deepEqual(account.directory.administrators, []);
  assert.equal((await read(browser.cookie)).directory.admin, true);
  assert.notEqual(desktop.cookie, browser.cookie);
  await assert.rejects(send(device, { key }, null, "claim"), { status: 410 });
  state.enabled = false;
  await assert.rejects(read(desktop.cookie), { status: 401 });
  state.enabled = true;
  await assert.rejects(read(desktop.cookie), { status: 401 });
});
