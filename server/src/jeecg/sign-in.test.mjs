import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const { JSDOM } = createRequire(import.meta.url)("jsdom");
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

async function page(t, app = "board") {
  const { window } = new JSDOM(
    read("./board-entry.html").replace('data-app="board"', 'data-app="' + app + '"'),
    { url: "https://work.example.org/", pretendToBeVisual: true },
  );
  t.after(() => window.close());
  const { document } = window;
  const form = document.querySelector("form");
  const { username, password, captcha } = form.elements;
  const state = { now: 1000, issued: 0, attempts: [], redirects: [], status: 200, error: "" };
  const timers = new Set();
  const fetch = async (path, init) => {
    const root = app === "tasks" ? "/organization/tasks/" : "/organization/";
    if (path === root + "captcha") {
      const checkKey = (++state.issued).toString(16).padStart(32, "0");
      if (state.captchaDown) throw Error("offline");
      return Response.json({ image: "data:image/png;base64,YWJj", checkKey });
    }
    assert.equal(path, root + "login");
    state.attempts.push(JSON.parse(init.body));
    return Response.json(state.status === 200 ? { ok: true, prefix: "ZM" } : { error: state.error }, { status: state.status });
  };
  const repeat = (f) => { timers.add(f); return f; };
  window.setInterval = repeat;
  window.clearInterval = (id) => timers.delete(id);
  runInNewContext(read("./sign-in.mjs"), {
    document, window, fetch, AbortSignal,
    Date: { now: () => state.now },
    setInterval: repeat, clearInterval: window.clearInterval,
    location: { replace: (to) => state.redirects.push(to) },
  });
  await tick();
  username.value = " Alex ";
  password.value = " test with spaces ";
  captcha.value = "x3Q7";
  const q = (s) => document.querySelector(s);
  return Object.assign(state, {
    username, password, captcha, document, q, window,
    async submit() { q("#submit").click(); await tick(); },
    async advance(ms) { state.now += ms; for (const f of [...timers]) f(); await tick(); },
  });
}

for (const app of ["board", "tasks"]) {
  test(app + " preserves password only in the form on captcha rejection and retries with a new code", async (t) => {
    const p = await page(t, app);
    p.status = 401;
    p.error = "验证码错误或已过期，请重试。";
    await p.submit();
    assert.equal(p.password.value, " test with spaces ");
    assert.equal(p.captcha.value, "");
    assert.equal(p.document.activeElement, p.captcha);
    assert.equal(p.issued, 2);
    assert.equal(p.window.localStorage.length + p.window.sessionStorage.length, 0);
    p.captcha.value = "F8c7";
    p.status = 200;
    await p.submit();
    assert.equal(p.attempts.length, 2);
    assert.notEqual(p.attempts[0].checkKey, p.attempts[1].checkKey);
    assert.equal(p.attempts[1].password, " test with spaces ");
    assert.equal(p.attempts[1].username, "Alex");
    assert.deepEqual(p.redirects, [app === "board" ? "/ZM/dashboard" : "/nuphos.html"]);
    assert.equal(p.password.value, "");
  });
  test(app + " never posts stale challenges after a suspended timer", async (t) => {
    const p = await page(t, app);
    p.now += 95000;
    await p.submit();
    assert.equal(p.attempts.length, 0);
    assert.equal(p.issued, 2);
    assert.equal(p.captcha.value, "");
    assert.equal(p.password.value, " test with spaces ");
    assert.match(p.q("#notice").textContent, /更新|更换/);
  });
  test(app + " refreshes on resume but never polls while hidden or discards an unexpired answer", async (t) => {
    const p = await page(t, app);
    await p.advance(48000);
    assert.equal(p.issued, 1);
    assert.equal(p.captcha.value, "x3Q7");
    Object.defineProperty(p.document, "hidden", { configurable: true, value: true });
    await p.advance(85000);
    assert.equal(p.issued, 1);
    Object.defineProperty(p.document, "hidden", { value: false });
    p.document.dispatchEvent(new p.window.Event("visibilitychange"));
    await tick();
    assert.equal(p.issued, 2);
    assert.equal(p.captcha.value, "");
    assert.equal(p.attempts.length, 0);
  });
}

test("failed identity check clears password and never retries it or claims suspension", async (t) => {
  const p = await page(t);
  p.status = 401;
  p.error = "账号或密码错误，或账号已停用。";
  await p.submit();
  assert.equal(p.password.value, "");
  assert.equal(p.document.activeElement, p.password);
  assert.doesNotMatch(p.q("#notice").textContent, /已停用/);
  assert.match(p.q("#notice").textContent, /大小写/);
  assert.equal(p.attempts.length, 1);
});

test("visible expiry renews once, network failure offers manual recovery", async (t) => {
  const p = await page(t);
  p.captchaDown = true;
  await p.advance(62000);
  assert.equal(p.issued, 2);
  assert.equal(p.q("#submit").disabled, true);
  p.password.focus();
  p.password.dispatchEvent(new p.window.Event("input", { bubbles: true }));
  await tick();
  assert.equal(p.issued, 2);
  await p.advance(70000);
  assert.equal(p.issued, 2);
  p.captchaDown = false;
  p.q("#refresh").click();
  await tick();
  assert.equal(p.q("#submit").disabled, false);
  assert.equal(p.password.value, " test with spaces ");
});

test("captcha cleanup and repeated clicks never modify the password or submit twice", async (t) => {
  const p = await page(t);
  p.captcha.value = " ４ Ｆｈ１ ";
  p.captcha.dispatchEvent(new p.window.Event("input", { bubbles: true }));
  assert.equal(p.captcha.value, "4Fh1");
  p.q("#submit").click();
  p.q("#submit").click();
  await tick();
  assert.equal(p.attempts.length, 1);
  assert.equal(p.attempts[0].captcha, "4Fh1");
  assert.equal(p.attempts[0].password, " test with spaces ");
});

test("leaving the page conceals a revealed password, inactivity suspends refresh", async (t) => {
  const p = await page(t);
  p.q('button[aria-label="显示密码"]').click();
  assert.equal(p.password.type, "text");
  Object.defineProperty(p.document, "hidden", { configurable: true, value: true });
  p.document.dispatchEvent(new p.window.Event("visibilitychange"));
  assert.equal(p.password.type, "password");
  Object.defineProperty(p.document, "hidden", { value: false });
  await p.advance(121000);
  assert.equal(p.issued, 1);
  assert.equal(p.q("#submit").disabled, true);
  p.captcha.focus();
  await tick();
  assert.equal(p.issued, 2);
  assert.equal(p.password.value, " test with spaces ");
  assert.equal(p.q("#submit").disabled, false);
});

test("an employee denied board access gets a task link without transferring a credential", async (t) => {
  const p = await page(t);
  p.status = 403;
  p.error = "此账号没有协同管理权限";
  await p.submit();
  assert.equal(p.password.value, "");
  assert.equal(p.q("a")?.getAttribute("href"), "/nuphos.html");
  assert.match(p.q("#notice").textContent, /我的任务/);
  assert.equal(p.attempts.length, 1);
  assert.equal(p.redirects.length, 0);
});
