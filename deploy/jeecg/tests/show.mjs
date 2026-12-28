import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const { chromium } = createRequire(root + "package.json")("@playwright/test");
const base = process.env.ZM_ORIGIN,
  dir = process.env.ZM_FIXTURE;
assert.equal(process.env.ZM_LOCAL_TEST, "1");
assert.equal(new URL(base).hostname, "127.0.0.1");
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const raw = out + "/raw";
mkdirSync(raw, { recursive: true });
const screen = { width: 1400, height: 860 },
  recordVideo = { dir: raw, size: screen };
const chrome = await chromium.launch({ channel: "chrome", headless: true });
const context = await chrome.newContext({
  viewport: screen,
  recordVideo,
  locale: "zh-CN",
});
const admin = await context.newPage();
const staff = [];
let client;
const logs = [],
  frames = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const timeout = 16000;
const since = new Map();
let step = 0,
  ordinal = 0,
  active,
  point;
function watch(p) {
  p.setDefaultTimeout(timeout);
  p.on("pageerror", (e) => console.warn("界面报错", e.message.slice(0, 110)));
  p.on("response", async (r) => {
    if (
      !r.url().startsWith(base + "/api/") &&
      !r.url().endsWith("/organization/session")
    )
      return;
    const op = r.url().split("/").at(-1);
    if (
      ![
        "session",
        "configure",
        "create",
        "login",
        "logout",
        "return",
        "accept",
        "run",
        "review",
      ].includes(op)
    )
      return;
    if (op === "state" && r.ok()) return;
    const info = await r.json().catch(() => ({}));
    logs.push({
      at: new Date().toISOString(),
      view: p === admin ? "admin" : "employee",
      op,
      status: r.status(),
      id: info.id,
      phase: info.phase,
      rev: info.rev,
    });
    if (!r.ok() && op !== "state") console.warn(op, r.status(), info.error);
  });
}
const name = (i) => String(i).padStart(2, "0");
async function mark(i, p) {
  step = i;
  ordinal = 0;
  active = p;
  point = null;
  console.log("环节", i, p === admin ? "管理端" : "业务流程成员视图");
  await p.bringToFront();
  await wait(140);
  await snap();
}
async function snap(tag = "") {
  const p = active;
  await wait(120);
  const file = name(step) + "-" + name(++ordinal) + ".png";
  await p.screenshot({ path: out + "/" + file, scale: "css" });
  frames.push({
    file,
    tag,
    step,
    point,
    ms: Date.now() - since.get(p),
    source: p === admin ? "admin" : "employee",
  });
  writeFileSync(out + "/shots.json", JSON.stringify(frames, null, 2));
}
const btn = (p, k) => p.getByRole("button", { name: k, exact: true });
const nav = (p, k) =>
  p.locator(".board nav").getByText(k, { exact: false }).first();
const card = (p, k) =>
  p
    .locator(".card")
    .filter({ has: p.getByRole("heading", { name: k, exact: true }) });
async function click(l, record = true) {
  await l.waitFor({ state: "visible" });
  await l.scrollIntoViewIfNeeded();
  const b = await l.boundingBox();
  point = {
    x: Math.round(b.x + b.width * 0.55),
    y: Math.round(b.y + b.height * 0.5),
  };
  await active.mouse.move(point.x, point.y, { steps: 8 });
  if (record) await snap("click");
  await l.click();
  await wait(185);
}
async function openMember(user) {
  const org = process.env.ZM_ORG_URL;
  assert.equal(new URL(org).hostname, "127.0.0.1");
  const ctx = await chrome.newContext({
    viewport: screen,
    recordVideo,
    locale: "zh-CN",
    serviceWorkers: "block",
  });
  const p = await ctx.newPage();
  client = p;
  staff.push(p);
  watch(p);
  since.set(p, Date.now());
  await p.route("**/*", (route) =>
    [org, base].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  await p.goto(org, { waitUntil: "domcontentloaded", timeout: 80000 });
  const input = p.locator("input.fix-auto-fill").first();
  await input.waitFor({ timeout: 60000 });
  await wait(600);
  assert.equal(new URL(p.url()).origin, org);
  await input.fill(user);
  await p
    .locator("input[type=password]")
    .first()
    .fill(readFileSync(dir + "/" + user + ".pw", "utf8"));
  await p.locator("button.aui-link-login").first().click();
  // Simulate only the client transport in this browser fixture. Real devices
  // store their own session in Electron, separate from the JeecgBoot browser.
  const endpoint = base + "/organization/device/";
  const pair = await ctx.request.post(endpoint + "start", { data: {} });
  assert(pair.ok());
  const { code, key } = await pair.json();
  await p
    .getByText("连接客户端", { exact: true })
    .first()
    .click({ timeout: 24000 });
  assert.equal(await p.getByText("智能协同", { exact: true }).count(), 0);
  await p.getByLabel("客户端连接码").fill(code);
  const [approval] = await Promise.all([
    p.waitForResponse(
      (r) =>
        r.url() === endpoint + "approve" && r.request().method() === "POST",
    ),
    p.locator(".ant-modal:visible button.ant-btn-primary").click(),
  ]);
  assert.equal(approval.status(), 200);
  const claim = await ctx.request.post(endpoint + "claim", { data: { key } });
  assert.equal(claim.status(), 200);
  await p.goto(base + "/CMP/business-flows?tab=collaboration");
  await nav(p, "我的任务").waitFor({ timeout: 26000 });
  const employeeMenu = p.locator("aside.employee-sidebar nav");
  assert.equal(await employeeMenu.count(), 1);
  assert.deepEqual(await employeeMenu.locator("button span").allTextContents(),
    ["我的任务", "待我处理", "神经节", "神经元", "验收记录"]);
  assert.equal(await nav(p, "人员与神经元").count(), 0);
  assert.equal(await nav(p, "商家管理").count(), 0);
  const sidebar = await employeeMenu.boundingBox();
  const body = await p.locator(".employee-workspace main").boundingBox();
  assert(sidebar && body && sidebar.x + sidebar.width <= body.x + 1);
  return p;
}
async function refresh(p) {
  await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/api/state") && r.ok()),
    click(btn(p, "刷新"), false),
  ]);
}
async function check(p, t) {
  await p.getByText(t, { exact: false }).first().waitFor();
}
async function run() {
  watch(admin);
  since.set(admin, Date.now());
  const org = process.env.ZM_ORG_URL;
  assert.equal(new URL(org).hostname, "127.0.0.1");
  await admin.route("**/*", (r) =>
    ["127.0.0.1", "localhost", ""].includes(new URL(r.request().url()).hostname)
      ? r.continue()
      : r.abort(),
  );
  await admin.goto(org + "/", {
    waitUntil: "domcontentloaded",
    timeout: 90000,
  });
  const inputs = admin.locator("input.fix-auto-fill");
  await inputs.first().waitFor({ timeout: 90000 });
  await wait(650);
  await mark(1, admin);
  await inputs.first().fill("director");
  await admin
    .locator("input[type=password]")
    .first()
    .fill(readFileSync(dir + "/director.pw", "utf8"));
  await click(admin.locator("button.aui-link-login").first());
  await admin
    .getByText("系统管理", { exact: true })
    .first()
    .waitFor({ timeout: 30000 });
  await click(admin.getByText("系统管理", { exact: true }).first(), false);
  await click(admin.getByText("用户管理", { exact: true }).first(), false);
  await admin
    .getByText("林舟", { exact: true })
    .first()
    .waitFor({ timeout: 20000 });
  await wait(500);
  assert.equal(await admin.getByText("跨组织成员", { exact: true }).count(), 0);
  await mark(2, admin);
  await snap("directory");
  await click(admin.getByText("智能协同", { exact: true }).first());
  await admin.waitForURL(/business-flows/, { timeout: 18000 });
  const flows = base + "/CMP/business-flows";
  const people = admin.locator(".people");
  await people.waitFor({ timeout: 24000 });
  assert.equal(admin.url(), flows + "?tab=collaboration");
  await admin.goto(flows + "?tab=sources");
  await btn(admin, "新建资料").first().waitFor();
  assert.equal(
    await btn(admin, "资料管理").getAttribute("aria-pressed"),
    "true",
  );
  const reference = "经营分析 · 销量核算口径";
  if (!(await admin.getByText(reference, { exact: true }).count())) {
    await btn(admin, "新建资料").first().click();
    await admin.locator("input[name=sourceTitle]").fill(reference);
    await admin
      .locator("textarea[name=sourceBody]")
      .fill(
        "两期件数按同一统计范围比较。变化比例等于本期和上期件数之差除以上期件数。",
      );
    await admin.locator("select[name=scope]").selectOption("all");
    await btn(admin, "保存资料").click();
    await admin.getByText(reference, { exact: true }).waitFor();
    await admin.reload();
    await admin.getByText(reference, { exact: true }).waitFor();
  }
  console.log("原生资料管理已读取保存的资料");
  await mark(3, admin);
  await snap("sources");
  await click(btn(admin, "人机协同"));
  await people.waitFor();
  assert.equal(admin.url(), flows + "?tab=collaboration");
  await snap("paperclip");
  const lin = people.locator(".list button").filter({ hasText: "林舟" });
  await click(lin);
  await snap("person");
  const assigned = people.locator(".relation").filter({ hasText: "运营总助" });
  if (!(await assigned.count())) {
    await admin
      .getByLabel("选择要关联的神经元或神经节")
      .selectOption("unit_ops");
    await click(btn(admin, "添加关联"));
    assert.equal(
      await btn(admin, "负责人 林舟").getAttribute("aria-pressed"),
      "true",
    );
    await click(btn(admin, "保存协同配置"));
    await admin.locator(".dialog").waitFor({ state: "hidden" });
    await assigned.waitFor();
    await snap("change");
  }
  await admin.reload();
  await lin.click();
  await assigned.waitFor();
  await snap("saved");
  console.log("按人配置已通过刷新回读");
  await mark(4, admin);
  await click(nav(admin, "按神经节"));
  await btn(admin, "新建神经节").waitFor();
  await snap("groups");
  client = await openMember("lin");
  await client.screenshot({ path: out + "/employee.png" });
  if (process.argv.includes("--smoke")) return;
  await flow();
}
try {
  await run();
} catch (e) {
  console.warn(String(e).slice(0, 520));
  for (const [p, k] of [
    [admin, "admin"],
    [client, "employee"],
  ])
    if (p)
      await p
        .screenshot({ path: out + "/failure-" + k + ".png", scale: "css" })
        .catch(() => {});
  process.exitCode = 1;
} finally {
  writeFileSync(out + "/events.json", JSON.stringify(logs, null, 2));
  const files = {
    admin: await admin.video()?.path(),
    employees: await Promise.all(staff.map((p) => p.video()?.path())),
  };
  writeFileSync(out + "/clips.json", JSON.stringify(files));
  for (const p of staff) await p.context().close();
  await context.close();
  await chrome.close();
}

async function flow() {
  const a = admin;
  let p = client;
  const groupName = "经营分析与复核";
  const target = "上期 120 件，本期 90 件。请核对销量变化并列出核算依据。";
  const rerun = await card(a, groupName).count();
  await mark(5, a);
  if (rerun) {
    await click(card(a, groupName).getByText("配置协同"));
  } else {
    await click(btn(a, "新建神经节"));
    await a.getByLabel("神经节名称").fill(groupName);
    for (const k of ["运营总助", "商品运营", "财务复核"])
      await click(btn(a, k));
    await a.getByLabel("主协调神经元").selectOption("ops");
    await a
      .getByLabel("长期职责")
      .fill("持续跟踪销量变化，统一商品与财务的分析口径。");
    await a
      .getByLabel("协作步骤与验收标准")
      .fill(
        "商品岗对比两期件数，财务岗独立复算，运营总助汇总，人工复核后签字。",
      );
  }
  await snap();
  await mark(6, a);
  for (const role of [
    "负责人 陈总监",
    "负责人 林舟",
    "复核人 许宁",
    "决策人 陈言",
  ]) {
    const item = btn(a, role);
    if ((await item.getAttribute("aria-pressed")) !== "true") await click(item);
  }
  await snap("configured");
  await mark(7, a);
  await click(btn(a, "保存协同配置"));
  await a.locator(".dialog").waitFor({ state: "hidden" });
  await card(a, groupName).waitFor();
  await snap("team");
  await mark(8, p);
  // This browser signed in before the administrator saved the new assignment.
  await refresh(p);
  await click(nav(p, "神经节"));
  await click(card(p, groupName).getByText("发起任务"));
  await p.getByLabel("本次任务目标").fill(target);
  await snap();
  await click(btn(p, "确认派单"));
  await p.locator(".detail .review").waitFor();
  await snap("created");
  await mark(9, a);
  await refresh(a);
  await click(nav(a, "任务跟踪"));
  await a.locator(".detail").getByText("等待 许宁", { exact: false }).waitFor();
  await check(a, "25.0%");
  await snap();
  const task = logs.findLast((e) => e.op === "create" && e.status === 200);
  assert(task?.id);
  const short = task.id.slice(0, 8).toUpperCase();
  const same = async (page) => {
    await check(page, short);
    assert((await page.locator(".detail").innerText()).includes(short));
  };
  await same(a);
  p = await openMember("xu");
  await mark(10, p);
  await mark(11, p);
  await same(p);
  await click(nav(p, "待我处理"));
  await same(p);
  await snap();
  await mark(12, p);
  await p.getByLabel("处理意见").fill("请补充上期基数和变化比例的计算公式。");
  await click(btn(p, "退回修改"));
  await p.locator(".detail .queued").waitFor();
  await snap("returned");
  await mark(13, a);
  await refresh(a);
  await same(a);
  await a.locator(".detail").getByText("第 2 轮", { exact: false }).waitFor();
  await click(btn(a, "按意见重做"));
  await a
    .locator(".detail .callout")
    .getByText("补充计算口径", { exact: false })
    .waitFor();
  await snap("reworked");
  await mark(14, p);
  await refresh(p);
  await p
    .locator(".detail .callout")
    .getByText("补充计算口径", { exact: false })
    .waitFor();
  await same(p);
  await p
    .getByLabel("处理意见")
    .fill("基数和计算公式已核对，降幅为百分之二十五。");
  await click(btn(p, "复核通过"));
  await p.locator(".detail .decision").waitFor();
  await snap("reviewed");
  p = await openMember("chen");
  await mark(15, p);
  await same(p);
  await click(nav(p, "待我处理"));
  await snap();
  await mark(16, p);
  await p
    .getByLabel("处理意见")
    .fill("两期件数和降幅已核实，同意将本次分析归档。");
  await click(btn(p, "确认演练验收"));
  await check(p, "已验收");
  await p.locator(".detail .accepted").waitFor();
  await snap("accepted");
  await mark(17, a);
  await refresh(a);
  await a.locator(".detail .accepted").waitFor();
  await same(a);
  await snap("admin");
  await a.locator(".event").last().scrollIntoViewIfNeeded();
  await snap();
  await mark(18, p);
  await click(nav(p, "验收记录"));
  await check(p, "验收依据");
  await same(p);
  assert((await p.locator(".detail .callout").innerText()).includes("25.0%"));
  await snap("memory");
  await wait(900);
  for (const op of ["return", "run", "review", "accept"]) {
    assert(
      logs.find((e) => e.op === op && e.id === task.id && e.status === 200),
    );
  }
  await a
    .getByRole("button", { name: /业务案卷/ })
    .first()
    .click();
  await a
    .getByText("#" + short, { exact: false })
    .first()
    .waitFor();
  await a.screenshot({ path: out + "/case.png" });
  await btn(a, "查看协同任务").click();
  await a.locator(".detail .accepted").waitFor();
  await same(a);
  assert.equal(new URL(a.url()).searchParams.get("task"), task.id);
  await a.screenshot({ path: out + "/opened-from-case.png" });
  await btn(a, "资料管理").click();
  await a.getByText("经营分析 · 销量核算口径", { exact: true }).waitFor();
  console.log("案卷回到同一任务，原资料仍可见");
  console.log("两套网页联调成功", task.id);
}
