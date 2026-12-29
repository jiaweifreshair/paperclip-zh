import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPasswordLogin, PasswordLoginError } from "./jeecg-password.mjs";

const issuer = "http://127.0.0.1:18080/jeecg-boot";
const image = "data:image/jpg;base64,YWJj";
function fixture() {
  const calls = [];
  const upstream = {
    success: true,
    result: { token: "test-session", userInfo: { loginTenantId: 71 } },
  };
  const auth = createPasswordLogin(issuer, 71, async (url, init) => {
    const path = url.substring(issuer.length);
    calls.push({ path, ...init });
    assert.equal(init.redirect, "error");
    if (path.startsWith("/sys/randomImage/"))
      return Response.json({ success: true, result: image });
    if (path === "/sys/login") return Response.json(upstream);
    assert.equal(path, "/sys/logout");
    return Response.json({ success: true });
  });
  return { auth, calls, upstream };
}
const form = { username: " alex ", password: "  secret ", captcha: "A8b2" };
const fails = (status) => (e) =>
  e instanceof PasswordLoginError &&
  e.status === status &&
  !/secret|test-session/.test(e.message);
test("both services ship identical Jeecg password contracts", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.equal(
    read("./jeecg-password.mjs"),
    read("../../../../ontology-studio/src/jeecg-password.mjs"),
  );
});
test("only a current locally issued challenge reaches native login, exactly once", async () => {
  const { auth, calls } = fixture();
  const c = await auth.captcha();
  assert.equal(c.image, image);
  assert.match(c.checkKey, /^[a-f0-9]{32}$/);
  assert.equal(calls[0].path, "/sys/randomImage/" + c.checkKey);
  const input = { ...form, checkKey: c.checkKey };
  await assert.rejects(auth.login({ ...input, tenant: 999 }), fails(400));
  await assert.rejects(
    auth.login({ ...input, checkKey: "e".repeat(32) }),
    fails(400),
  );
  const attempt = auth.login(input);
  await assert.rejects(auth.login(input), fails(400));
  assert.equal(await attempt, "test-session");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, "/sys/login");
  assert.equal(calls[1].headers["X-Version"], "v3");
  assert.deepEqual(JSON.parse(calls[1].body), { ...input, username: "alex" });
});
test("failed verification and unexpected tenant cannot issue a local session", async () => {
  for (const [status, overrides] of [
    [401, { success: false, code: 412, message: "secret" }],
    [401, { success: false }],
    [
      403,
      { result: { token: "test-session", userInfo: { loginTenantId: 72 } } },
    ],
  ]) {
    const { auth, calls, upstream } = fixture();
    Object.assign(upstream, overrides);
    const { checkKey } = await auth.captcha();
    await assert.rejects(auth.login({ ...form, checkKey }), fails(status));
    if (status === 403) {
      assert.equal(calls.at(-1).path, "/sys/logout");
      assert.equal(calls.at(-1).headers["X-Access-Token"], "test-session");
    }
  }
});
test("refuses unsafe backends, non-image results and transport errors", async () => {
  assert.throws(() => createPasswordLogin("http://example.org", 71));
  for (const stub of [
    async () =>
      Response.json({ success: true, result: "data:text/html;base64,YQ==" }),
    async () => {
      throw Error("secret");
    },
  ]) {
    await assert.rejects(
      createPasswordLogin(issuer, 71, stub).captcha(),
      fails(503),
    );
  }
});
