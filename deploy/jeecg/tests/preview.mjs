// Preview the real board in a temporary browser profile using only a local fixture.
// No login state is copied out of the browser, or sent to remote instances.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const {
  ZM_ORIGIN: base,
  ZM_ORG_URL: org,
  ZM_FIXTURE: dir,
  ZM_LOCAL_TEST: local,
} = process.env;
assert.equal(local, "1");
assert.equal(new URL(base).hostname, "127.0.0.1");
assert.equal(new URL(org).hostname, "127.0.0.1");
const flows = base + "/CMP/business-flows";
const visible = process.argv.includes("--visible");
const browser = await chromium.launch({
  channel: "chrome",
  headless: !visible,
  args: ["--window-size=1450,955"],
});
const page = await browser.newPage({
  viewport: visible ? null : { width: 1400, height: 860 },
  locale: "zh-CN",
});
page.setDefaultTimeout(25000);
try {
  await page.route("**/*", (r) =>
    [new URL(org).origin, new URL(base).origin].includes(
      new URL(r.request().url()).origin,
    )
      ? r.continue()
      : r.abort(),
  );
  await page.goto(org, { waitUntil: "domcontentloaded", timeout: 90000 });
  const username = page.locator("input.fix-auto-fill").first();
  await username.waitFor({ timeout: 90000 });
  await username.fill("director");
  await page
    .locator('input[type="password"]')
    .first()
    .fill(readFileSync(dir + "/director.pw", "utf8"));
  await page.locator("button.aui-link-login").first().click();
  await page.getByText("智能协同", { exact: true }).first().click();
  await page.waitForURL(flows + "?tab=collaboration");
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const people = page.locator(".people");
  await people.waitFor();
  await page.goto(flows + "?tab=sources");
  await btn("新建资料").first().waitFor();
  assert.equal(await btn("资料管理").getAttribute("aria-pressed"), "true");
  await btn("人机协同").click();
  await people.waitFor();
  assert.equal(page.url(), flows + "?tab=collaboration");
  const name = "经营分析与复核";
  if (await people.locator(".relation").filter({ hasText: name }).count()) {
    await btn("神经节").click();
    const group = page.getByRole("article", { name, exact: true });
    await group.getByRole("button", { name: "配置协同" }).click();
    await page.getByRole("dialog").waitFor();
    for (const role of [
      "负责人 陈总监",
      "负责人 林舟",
      "复核人 许宁",
      "决策人 陈言",
    ]) {
      assert.equal(await btn(role).getAttribute("aria-pressed"), "true");
    }
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "关闭" })
      .click();
    await page.goto(flows + "?tab=collaboration");
  }
  await people.locator(".list button").filter({ hasText: "林舟" }).click();
  await people.locator(".relation").filter({ hasText: "运营总助" }).waitFor();
  console.log(
    page.url(),
    "已进入林舟的协同分工",
    await people.locator(".relation").count(),
    "条",
  );
  if (visible) {
    await page.bringToFront();
    await page.waitForEvent("close", { timeout: 0 });
  }
} finally {
  await browser.close();
}
