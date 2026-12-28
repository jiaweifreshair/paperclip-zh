// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/api-error";
import { initializeLanguage } from "../i18n/workbench";
import * as clipboard from "../lib/clipboard";
import { BusinessFlows } from "./BusinessFlows";

const api = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock("../api/client", async () => ({ api, ApiError: (await import("../api/api-error")).ApiError }));
vi.mock("../context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "org" }) }));
vi.mock("../context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs: vi.fn() }) }));
vi.mock("../api/companies-query", () => ({
  useAccountSessionQuery: () => ({ data: { user: { id: "me", name: "我" } } }),
}));
vi.mock("../components/ZhimaiCrewBoard", () => ({ ProcedureActivity: () => null }));
vi.mock("../components/AgentAvatar", () => ({ AgentAvatar: () => null }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

const item = { id: "case", companyId: "org", scene: "O09", rev: 3, state: "need", name: "核算案卷", materialKeys: [] };
const unavailable = new ApiError("Unavailable", 502, { code: "WORKER_UNAVAILABLE" });
const denied = new ApiError("Forbidden", 403, {});
const errors = new Map<string, Error>();
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

async function flush() {
  await act(async () => {
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

const ganglion = {
  id: "team", scene: "gang_" + "a".repeat(32), name: "售后复盘", enabled: true, rev: 5, version: "g3",
  ganglion: { leadRole: "custom", memberRoles: ["custom", "second"], mission: "控制退款率", sop: "对照账目" },
};
const governance = {
  admins: [{ userId: "me", status: "active" }], memberRoles: [], feishuSources: [],
  identities: ["custom", "second", "third"].map((roleKey, idx) => ({
    id: roleKey, roleKey, agentId: "agent-" + roleKey, displayName: "岗位" + idx, status: "active",
  })),
};

async function render(message = "", otherCases: Record<string, unknown>[] = [], route = "/", admin = true,
  fixture?: { definitions: Record<string, unknown>[]; governance: Record<string, unknown> }) {
  // Rendering the page directly skips the browser entry point's language initialization.
  initializeLanguage();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  api.get.mockResolvedValue({ companyId: "org", plans: [] });
  api.post.mockImplementation(async (path: string) => {
    const key = path.split("/").at(-1)!;
    if (errors.has(key)) throw errors.get(key);
    if (key === "flows") return { data: { cases: [{ ...item, message }, ...otherCases], definitions: fixture?.definitions ?? (route === "/" ? [] : [ganglion]) } };
    if (key === "governance" && route !== "/") return { data: { ...governance, admins: admin ? governance.admins : [], ...fixture?.governance } };
    if (key === "flow-start") return { data: { case: item } };
    if (key === "flow-detail") return { data: { case: { ...item, message }, steps: [] } };
    return { data: { identities: [], admins: [], memberRoles: [], feishuSources: [] } };
  });
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[route]}><BusinessFlows /></MemoryRouter></QueryClientProvider>);
  });
  await flush();
  await flush();
}

it("never opens a different case when a receipt refers to an unavailable case", async () => {
  await render("", [], "/?tab=cases&case=unavailable");
  expect(host.textContent).toContain("当前列表中没有这份案卷");
  expect(api.post.mock.calls.some(([path]) => path.endsWith("/flow-detail"))).toBe(false);
});

it("selects the case linked from a receipt even when it is not the first case", async () => {
  await render("", [{...item, id: "linked"}], "/?tab=cases&case=linked");
  const details = api.post.mock.calls.filter(([path]) => path.endsWith("/flow-detail"));
  expect(details.map(([, body]) => body.params.caseId)).toEqual(["linked"]);
});

async function refresh(key: string, error?: Error) {
  if (error) errors.set(key, error);
  else errors.delete(key);
  await act(async () => { await client.invalidateQueries({ queryKey: ["zhimai-plugin-org", key, "org"] }); });
  await flush();
}

function findButton(text: string) {
  return Array.from(host.querySelectorAll("button")).find(button => button.textContent?.trim() === text);
}

function button(text: string) {
  const control = findButton(text);
  expect(control, text).toBeDefined();
  return control!;
}

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  errors.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("copies only the local MCP endpoint and clears the success state when copying fails", async () => {
  const write = vi.spyOn(clipboard, "copyTextToClipboard")
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("Clipboard blocked"))
    .mockResolvedValueOnce(undefined);
  await render();
  api.get.mockResolvedValue([]);
  await act(async () => { button("岗位治理").click(); });
  await flush();
  await vi.waitFor(() => expect(findButton("复制本地智能体接入配置")).toBeDefined());
  await act(async () => { button("复制本地智能体接入配置").click(); });
  expect(write).toHaveBeenCalledTimes(1);
  expect(JSON.parse(write.mock.calls[0]![0])).toEqual({
    mcpServers: { zhimaiOrg: { type: "http", url: `${window.location.origin}/mcp/paperclip` } },
  });
  await act(async () => { button("已复制接入配置").click(); });
  expect(write).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("未能复制配置");
  expect(findButton("已复制接入配置")).toBeUndefined();
  await act(async () => { button("复制本地智能体接入配置").click(); });
  expect(write).toHaveBeenCalledTimes(3);
  expect(host.textContent).toContain("已复制本地智能体接入配置");
  expect(host.textContent).not.toContain("未能复制配置");
});

it("opens the legacy registry on the first read if the plugin is unavailable", async () => {
  errors.set("flows", unavailable);
  await render();
  expect(host.textContent).toContain("当前组织还没有发布业务流程");
});

it("keeps the case and blocks writes on a failed background refresh until recovery", async () => {
  await render();
  expect(button("中止").disabled).toBe(false);
  await refresh("flows", unavailable);
  expect(host.textContent).toContain("核算案卷");
  expect(host.textContent).toContain("刷新失败");
  expect(api.get).not.toHaveBeenCalled();
  expect(button("中止").disabled).toBe(true);
  expect(button("发起新流程").disabled).toBe(true);
  await act(async () => { button("中止").click(); });
  expect(findButton("确认中止")).toBeUndefined();
  await refresh("flows");
  expect(button("中止").disabled).toBe(false);
  expect(button("发起新流程").disabled).toBe(false);
});

it("shows cached detail read-only during a transient error and hides it on denial", async () => {
  await render();
  await refresh("flow-detail", unavailable);
  expect(button("中止").disabled).toBe(true);
  await refresh("flow-detail");
  expect(button("中止").disabled).toBe(false);
  await refresh("flow-detail", denied);
  expect(host.textContent).toContain("读取案卷详情失败");
  expect(findButton("中止")).toBeUndefined();
  expect(findButton("确认中止")).toBeUndefined();
});

it.each([401, 403])("hides cached company data on %i without switching to the legacy API", async (status) => {
  await render();
  expect(host.textContent).toContain("核算案卷");
  api.post.mockClear();
  await refresh("flows", new ApiError("Access denied", status, {}));
  expect(host.textContent).not.toContain("核算案卷");
  expect(api.get).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(api.post).toHaveBeenCalledTimes(1);
  await refresh("flows");
  expect(host.textContent).toContain("核算案卷");
});

it("gives the operator a draft action instead of showing the agent tool prompt", async () => {
  await render("Q07 待起草（请调用 zhimai_flow_read 获取脱敏上下文，生成草稿后调用 zhimai_flow_submit action=draft）。");
  expect(host.textContent).toContain("等待 AI神经元起草，可重试或手动提交。");
  expect(host.textContent).not.toContain("zhimai_flow_");
});

it("distinguishes all cases from work remaining in the desktop inbox", async () => {
  await render("", [
    { ...item, id: "accepted", state: "done", delivery: { decision: "accept" } },
    { ...item, id: "stopped", state: "stopped" },
    { ...item, id: "manual", state: "done", manualTransfer: true },
    { ...item, id: "waiting", state: "done" },
    { ...item, id: "review", state: "review" },
    { ...item, id: "draft", state: "draft_pending" },
  ]);
  expect(host.textContent).toContain("7 份案卷（4 份待处理）");
  expect(findButton("业务案卷 7")).toBeDefined();
});

it("shows the ganglion mark for a group and keeps the individual neuron count", async () => {
  await render();
  expect(host.querySelector("h1 img")?.getAttribute("src")).toContain("civilization.svg");
  const tab = button("神经节");
  expect(tab.querySelector("svg image")?.getAttribute("href")).toContain("team.svg");
  api.get.mockResolvedValue([]);
  await act(async () => { tab.click(); });
  await flush();
  await vi.waitFor(() => expect(host.querySelector('[aria-label="神经节管理"]')).not.toBeNull());
  expect(host.textContent).toContain("0 个神经节");
  expect(host.querySelector("header")?.textContent).toContain("0 个神经元");
  expect(host.textContent).toContain("创建神经节");
});

const ganglionRoute = "/business-flows?tab=ganglions";
async function press(name: string) {
  await act(async () => button(name).click());
  await flush();
}

it("keeps a paused ganglion available for editing and resumes its own definition", async () => {
  await render("", [], ganglionRoute);
  await act(async () => {
    client.setQueryData(["zhimai-plugin-org", "flows", "org"], {
      definitions: [{ ...ganglion, enabled: false }], cases: [item],
    });
  });
  await flush();
  expect(button("下达目标").disabled).toBe(true);
  expect(button("编辑").disabled).toBe(false);
  await press("恢复");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/flow-toggle", {
    companyId: "org", params: { definitionId: "team", enabled: true },
  });
});

it("requires unavailable seats to be replaced before resuming work", async () => {
  await render("", [], ganglionRoute);
  await act(async () => {
    client.setQueryData(["zhimai-plugin-org", "governance", "org"], {
      ...governance, identities: governance.identities.map(id => id.roleKey === "second" ? { ...id, agentId: null } : id),
    });
  });
  await flush();
  expect(button("下达目标").disabled).toBe(true);
  await press("编辑");
  await press("保存神经节");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("不可用");
  expect(api.post.mock.calls.some(([url]) => url.endsWith("ganglion-save"))).toBe(false);
});

it("shows the case's original ganglion roster without exposing a manual draft override", async () => {
  await render();
  await act(async () => {
    client.setQueryData(["zhimai-plugin-org", "flow-detail", "org", item.id], {
      case: { ...item, state: "draft_pending", scene: ganglion.scene, definitionVersion: "g1" }, steps: [],
      ganglion: { ...ganglion.ganglion, members: governance.identities },
    });
  });
  await flush();
  expect(host.textContent).toContain("主协调神经元 · 岗位0");
  expect(host.textContent).toContain("神经节 · g1");
  expect(findButton("提交草稿并推进")).toBeUndefined();
});

async function fill(name: string, value: string) {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${name}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

it("creates a second ganglion from dynamic roles, including the lead, without modifying the first", async () => {
  await render("", [], ganglionRoute);
  await press("创建神经节");
  await press("保存神经节");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(api.post.mock.calls.some(([url]) => url.endsWith("ganglion-save"))).toBe(false);
  await fill("name", "新团队");
  await fill("mission", "缩短答复时间");
  await fill("leadRole", "third");
  await fill("sop", "验收响应时长");
  const lead = host.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="岗位2"]')!;
  expect(lead.getAttribute("aria-checked")).toBe("true");
  expect(lead.disabled).toBe(true);
  await act(async () => host.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="岗位0"]')!.click());
  await press("保存神经节");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/ganglion-save", {
    companyId: "org", params: { name: "新团队", mission: "缩短答复时间", leadRole: "third",
      sop: "验收响应时长", memberRoles: ["third", "custom"] },
  });
});

it("edits the precise revision, preserves a rejected draft and toggles only the chosen definition", async () => {
  await render("", [], ganglionRoute);
  expect(host.textContent).toContain("对照账目");
  await press("编辑");
  await fill("name", "新版复盘");
  errors.set("ganglion-save", new ApiError("Revision conflict", 409, {}));
  await press("保存神经节");
  expect(host.textContent).toContain("刷新");
  expect(host.querySelector<HTMLInputElement>('[name="name"]')!.value).toBe("新版复盘");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/ganglion-save", {
    companyId: "org", params: { ...ganglion.ganglion, scene: ganglion.scene, expectedRev: 5, name: "新版复盘" },
  });
  await press("取消");
  await press("暂停");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/flow-toggle", {
    companyId: "org", params: { definitionId: "team", enabled: false },
  });
});

it("starts a ganglion with just a free-form objective and keeps it out of fixed blueprints", async () => {
  await render("", [], ganglionRoute, false);
  expect(findButton("编辑")).toBeUndefined();
  await press("下达目标");
  await vi.waitFor(() => expect(findButton("确认下达")).toBeDefined());
  expect(button("确认下达").disabled).toBe(true);
  await fill("objective", "对照本周数据，分析退货原因。");
  await press("确认下达");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/flow-start", {
    companyId: "org", params: { scene: ganglion.scene, version: "g3", materials: { 目标: "对照本周数据，分析退货原因。" }, idempotencyKey: expect.any(String) },
  });
  expect(button("流程蓝图 0")).toBeDefined();
});

const blueprint = {
  id: "trade-id", scene: "trade", name: "经营全程", version: "v1", enabled: true, requireSource: true, rev: 4, stepCount: 26,
};
const source = {
  id: "src", title: "经营周报", sourceKey: "week", sourceType: "docx", rev: 3,
  leaseUntilMs: Date.now() + 600_000, grants: ["custom"], reviewRequired: false, syncToWiki: false,
};
async function showSources(tab: string, data: Record<string, unknown> = {}) {
  await render("", [], "/business-flows?tab=" + tab, true, {
    definitions: [blueprint, { ...blueprint, id: "live-id", name: "直播验证", scene: "live", requireSource: false }],
    governance: data,
  });
}

it("opens the selected blueprint's source manager without changing the rule until asked", async () => {
  await showSources("definitions");
  expect(button("资料管理").getAttribute("aria-pressed")).toBe("false");
  expect(host.textContent).toContain("引用资料必选");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="管理经营全程的资料"]')!.click());
  await flush();
  await vi.waitFor(() => expect(findButton("改为可选")).toBeDefined());
  expect(host.textContent).toContain("经营全程");
  expect(host.textContent).toContain("还没有资料");
  expect(api.post.mock.calls.some(([url]) => url.includes("/actions/"))).toBe(false);
  await press("改为可选");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/flow-toggle", {
    companyId: "org", params: { definitionId: "trade-id", requireSource: false },
  });
});

it("lets admins add a restricted source and reports unsuccessful sync instead of claiming success", async () => {
  await showSources("sources");
  expect(button("资料管理").getAttribute("aria-pressed")).toBe("true");
  await press("添加飞书资料");
  await fill("sourceUrl", "https://test.feishu.cn.invalid/docx/wrong");
  await press("接入并同步");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await fill("sourceUrl", "https://demo.feishu.cn/base/FakeApp?table=tblExample&view=vewDemo&extra=ignored");
  await press("接入并同步");
  expect(host.textContent).toContain("至少选择一个岗位");
  expect(api.post.mock.calls.some(([url]) => url.includes("/actions/"))).toBe(false);
  await act(async () => host.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="岗位0"]')!.click());
  api.post.mockResolvedValueOnce({ data: { sourceId: "pending", status: "config_error" } });
  await press("接入并同步");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/feishu-connect", {
    companyId: "org", params: { sourceKey: expect.any(String), sourceType: "bitable", token: "FakeApp",
      tableId: "tblExample", viewId: "vewDemo", region: "cn", grants: ["custom"], syncToWiki: false },
  });
  expect(host.textContent).toContain("未能同步");
  expect(host.querySelector('[role="status"]')?.textContent).not.toContain("同步成功");
});

it("filters unavailable sources by role, lease and review, and keeps management actions admin-only", async () => {
  await showSources("sources", {
    admins: [], memberRoles: [{ userId: "me", roleKey: "custom", status: "active" }],
    feishuSources: [source, { ...source, id: "bad", title: "受限周报", grants: ["other"] },
      { ...source, id: "revoked", title: "撤回", leaseUntilMs: 0 },
      { ...source, id: "old", title: "到期", leaseUntilMs: 1 },
      { ...source, id: "review", title: "复核", reviewRequired: true }],
  });
  expect(host.textContent).toContain("经营周报");
  expect(host.textContent).not.toContain("受限周报");
  expect(host.textContent).toContain("待复核");
  expect(host.textContent).toContain("已过期");
  expect(host.textContent).toContain("未同步或已撤权");
  expect(findButton("添加飞书资料")).toBeUndefined();
  expect(findButton("同步到期资料")).toBeUndefined();
  await press("发起新流程");
  await vi.waitFor(() => expect(findButton("确认发起")).toBeDefined());
  const picker = host.querySelector<HTMLSelectElement>('[name="referenceSourceId"]')!;
  expect(Array.from(picker.options, option => option.value)).toEqual(["", "src"]);
  expect(button("确认发起").disabled).toBe(true);
  await fill("referenceSourceId", "src");
  expect(button("确认发起").disabled).toBe(false);
  await refresh("governance", denied);
  expect(host.textContent).not.toContain("经营周报");
  expect(button("确认发起").disabled).toBe(true);
});

it("returns from source management with the draft intact, preserves entity lookup and separates optional flows", async () => {
  await showSources("definitions", { feishuSources: [source] });
  expect(host.textContent).toContain("引用资料必选");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="管理经营全程的资料"]')!.click());
  await flush();
  await vi.waitFor(() => expect(findButton("选用资料")).toBeDefined());
  await press("选用资料");
  await vi.waitFor(() => expect(findButton("确认发起")).toBeDefined());
  expect(host.querySelector<HTMLSelectElement>('[name="referenceSourceId"]')?.value).toBe("src");
  await fill("order", "A21");
  await press("管理资料");
  await vi.waitFor(() => expect(findButton("返回发起页")).toBeDefined());
  await press("返回发起页");
  await vi.waitFor(() => expect(findButton("确认发起")).toBeDefined());
  expect(host.querySelector<HTMLInputElement>('[name="order"]')?.value).toBe("A21");
  await fill("referenceSourceId", "");
  expect(button("确认发起").disabled).toBe(false);
  await fill("order", "   ");
  expect(button("确认发起").disabled).toBe(true);
  await fill("referenceSourceId", "src");
  await press("直播验证 · 26 步");
  expect(host.querySelector<HTMLSelectElement>('[name="referenceSourceId"]')?.value).toBe("");
  expect(button("确认发起").disabled).toBe(false);
  await press("经营全程 · 26 步");
  await fill("referenceSourceId", "src");
  await press("确认发起");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/flow-start", {
    companyId: "org", params: expect.objectContaining({ scene: "trade", referenceSourceId: "src" }),
  });
});

it("does not hide management when there is no source, and lets the operator retry a failed read", async () => {
  await showSources("definitions");
  await press("发起流程");
  await vi.waitFor(() => expect(findButton("管理资料")).toBeDefined());
  expect(host.textContent).toContain("暂无可用资料");
  expect(button("确认发起").disabled).toBe(true);
  await fill("order", "A-123");
  errors.set("flow-start", new ApiError("Flow requires an authorized referenceSourceId or resolvable entityRefs", 400, {}));
  await press("确认发起");
  expect(host.textContent).toContain("未匹配到有效资料");
  await press("管理资料");
  await vi.waitFor(() => expect(findButton("添加飞书资料")).toBeDefined());
  await refresh("governance", unavailable);
  expect(host.textContent).toContain("资料读取失败");
  expect(host.textContent).not.toContain("还没有资料");
  expect(findButton("添加飞书资料")?.disabled ?? true).toBe(true);
  await refresh("governance");
  expect(button("添加飞书资料").disabled).toBe(false);
});

it("limits synchronization to the selected company and distinguishes no due sources from an update", async () => {
  await showSources("sources", { feishuSources: [source, { ...source, id: "doc2", title: "月报", grants: [] }] });
  const search = host.querySelector<HTMLInputElement>('[aria-label="搜索资料"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "月报");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.textContent).not.toContain("经营周报");
  expect(host.textContent).toContain("全部岗位");
  api.post.mockResolvedValueOnce({ data: { syncedCount: 0 } });
  await press("同步到期资料");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/feishu-sync-due", {
    companyId: "org", params: {},
  });
  expect(host.textContent).toContain("当前没有到期的资料");
});

const manual = { ...source, sourceType: "manual", body: "复核后再确认。" };

it("creates a scoped document and saves an edit against the exact version read", async () => {
  const data = { feishuSources: [] as (typeof manual)[] };
  await showSources("sources", data);
  await press("新建资料");
  await fill("sourceTitle", manual.title);
  await fill("sourceBody", manual.body);
  await press("保存资料");
  expect(host.textContent).toContain("至少选择一个岗位");
  await act(async () => host.querySelector<HTMLButtonElement>('[role="checkbox"][aria-label="岗位0"]')!.click());
  data.feishuSources.push(manual);
  api.post.mockResolvedValueOnce({ data: manual });
  await press("保存资料");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/source-save", {
    companyId: "org", params: { title: manual.title, body: manual.body, grants: ["custom"] },
  });
  api.post.mockResolvedValueOnce({ data: manual });
  await press("查看");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/source-read", {
    companyId: "org", params: { sourceId: "src" },
  });
  expect(host.textContent).toContain(manual.body);
  await press("编辑资料");
  await fill("sourceBody", "先检查签收记录。");
  errors.set("source-save", new ApiError("Revision conflict", 409, {}));
  await press("保存资料");
  expect(host.textContent).toContain("版本");
  expect(host.querySelector<HTMLTextAreaElement>('[name="sourceBody"]')!.value).toBe("先检查签收记录。");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/source-save", {
    companyId: "org", params: { sourceId: "src", expectedRev: 3, grants: ["custom"], title: manual.title, body: "先检查签收记录。" },
  });
  api.post.mockResolvedValueOnce({ data: { ...manual, rev: 4 } });
  await press("保存资料");
  expect(host.textContent).toContain("已保存第 4 版");
});

it("never writes back to Feishu, and starts the copy with its original scope", async () => {
  await showSources("sources", { feishuSources: [source] });
  api.post.mockResolvedValueOnce({ data: { ...source, body: "<script>仅文本</script>" } });
  await press("查看");
  expect(host.querySelector("script")).toBeNull();
  expect(host.textContent).toContain("<script>仅文本</script>");
  expect(findButton("编辑资料")).toBeUndefined();
  await press("另存为副本");
  api.post.mockResolvedValueOnce({ data: manual });
  await press("保存资料");
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/source-save", {
    companyId: "org", params: { title: expect.stringContaining(source.title), body: "<script>仅文本</script>", grants: ["custom"] },
  });
});

it("clears the document when permission is lost and hides all editing actions for readers", async () => {
  await showSources("sources", { admins: [], memberRoles: [{ userId: "me", roleKey: "custom", status: "active" }], feishuSources: [manual] });
  expect(findButton("新建资料")).toBeUndefined();
  api.post.mockResolvedValueOnce({ data: manual });
  await press("查看");
  expect(host.textContent).toContain(manual.body);
  expect(findButton("编辑资料")).toBeUndefined();
  await act(async () => {
    client.setQueryData(["zhimai-plugin-org", "governance", "org"], { ...governance, admins: [], feishuSources: [manual] });
  });
  await flush();
  expect(host.textContent).not.toContain(manual.body);
});

it("distinguishes a source-list storage failure from an empty company", async () => {
  await showSources("sources", { feishuSourcesFailed: true, feishuSources: [] });
  expect(host.textContent).toContain("资料读取失败");
  expect(host.textContent).not.toContain("还没有资料");
  expect(findButton("新建资料")?.disabled ?? true).toBe(true);
});

it("opens collaboration next to sources and assigns the selected company member, never the signed-in admin by default", async () => {
  await render("", [], "/CMP/business-flows?tab=sources");
  api.get.mockResolvedValue({ users: [
    { principalId: "coordinator", status: "active", user: { name: "部门主管" } },
    { principalId: "colleague", status: "active", user: { name: "运营同事" } },
  ] });
  expect(button("资料管理").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("人机协同").click());
  await flush();
  expect(button("人机协同").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("运营同事").click());
  expect(host.textContent).toContain("运营同事 的协同分工");
  expect(host.textContent).toContain("参与神经节 · 售后复盘");
  await act(async () => button("分配岗位").click());
  await flush();
  expect(api.post).toHaveBeenCalledWith("/plugins/zhimai.plugin-org/actions/member-role-set", {
    companyId: "org", params: { userId: "colleague", roleKey: "custom", action: "grant" },
  });
  await act(async () => button("资料管理").click());
  expect(button("资料管理").getAttribute("aria-pressed")).toBe("true");
});

it("keeps the collaboration deep link scoped to the selected company and hides editing for non-admins", async () => {
  await render("", [], "/CMP/business-flows?tab=collaboration", false);
  expect(button("人机协同").getAttribute("aria-pressed")).toBe("true");
  expect(findButton("分配岗位")).toBeUndefined();
  expect(host.textContent).toContain("请联系当前组织的协同管理员");
  expect(api.get).not.toHaveBeenCalledWith("/companies/org/user-directory", undefined);
});

it("shows the original team without offering local identities while the formal directory is pending", async () => {
  vi.stubEnv("VITE_ZHIMAI_DIRECTORY", "jeecg");
  try {
    await render("", [], "/CMP/business-flows?tab=collaboration");
    expect(host.textContent).toContain("等待接入组织目录");
    expect(host.textContent).toContain("售后复盘");
    expect(host.textContent).toContain("主协调");
    expect(findButton("分配岗位")).toBeUndefined();
    expect(findButton("发起任务")).toBeUndefined();
    await press("全部 Agent");
    expect(host.textContent).toContain("岗位2");
    expect(api.get.mock.calls.some(([url]) => url.includes("user-directory"))).toBe(false);
    expect(api.post.mock.calls.some(([url]) => url.includes("actions/"))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
