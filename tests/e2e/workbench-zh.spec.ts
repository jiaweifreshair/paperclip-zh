import { expect, test, type APIResponse, type Page } from "@playwright/test";

// Exercise the actual first-visit language before switching both ways.
test.use({ storageState: { cookies: [], origins: [] } });

async function json(response: APIResponse) {
  expect(response.ok(), response.statusText()).toBeTruthy();
  return response.json();
}

async function checkLanguage(page: Page, language: "zh-CN" | "en") {
  const zh = language === "zh-CN";
  await expect(page.locator("html")).toHaveAttribute("lang", language);
  await expect(page.getByRole("button", {
    name: zh ? "打开账户菜单" : "Open account menu", exact: true,
  })).toBeVisible();
  await expect(page.locator('nav a[href$="/issues"]').filter({
    hasText: zh ? "任务" : "Tasks", visible: true,
  }).first()).toBeVisible();
}

async function changeLanguage(page: Page, from: "zh-CN" | "en", to: "zh-CN" | "en") {
  const zh = from === "zh-CN";
  await page.getByRole("button", {
    name: zh ? "打开账户菜单" : "Open account menu", exact: true,
  }).click();
  const picker = page.getByRole("combobox", { name: zh ? "语言" : "Language", exact: true });
  await expect(picker).toHaveValue(from);
  page.once("dialog", async dialog => {
    if (dialog.type() === "confirm") await dialog.accept();
    else await dialog.dismiss();
  });
  await Promise.all([
    page.waitForEvent("load"),
    picker.selectOption(to),
  ]);
  await checkLanguage(page, to);
}

// Run only through Paperclip's disposable local_trusted Playwright server.
test("Chinese by default, persisted language changes and intact task data", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  expect(process.env.PAPERCLIP_E2E_SERVER_CONFIG).toBeTruthy();
  const health = await json(await request.get("/api/health"));
  expect(health.deploymentMode).toBe("local_trusted");
  await expect.poll(async () => (await json(await request.get("/api/health"))).status).toBe("ok");
  const company = await json(await request.post("/api/companies", { data: { name: "Tasks" } }));
  const task = await json(await request.post('/api/companies/' + company.id + '/issues', {
    data: { title: "Save", status: "backlog" },
  }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/' + company.issuePrefix + '/issues/' + task.identifier);
  await checkLanguage(page, "zh-CN");
  await changeLanguage(page, "zh-CN", "en");
  await page.reload();
  await checkLanguage(page, "en");
  await changeLanguage(page, "en", "zh-CN");
  await expect(page).toHaveURL(new RegExp("/issues/" + task.identifier + "(?:[?#].*)?$"));
  const saved = await json(await request.get('/api/issues/' + task.id));
  expect(saved).toMatchObject({ title: "Save", status: "backlog", companyId: company.id });
  expect(errors).toEqual([]);
});
