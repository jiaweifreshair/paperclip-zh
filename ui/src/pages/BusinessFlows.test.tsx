// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/api-error";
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

async function render(message = "", otherCases: Record<string, unknown>[] = [], route = "/", admin = true) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  api.get.mockResolvedValue({ companyId: "org", plans: [] });
  api.post.mockImplementation(async (path: string) => {
    const key = path.split("/").at(-1)!;
    if (errors.has(key)) throw errors.get(key);
    if (key === "flows") return { data: { cases: [{ ...item, message }, ...otherCases], definitions: route === "/" ? [] : [ganglion] } };
    if (key === "governance" && route !== "/") return { data: { ...governance, admins: admin ? governance.admins : [] } };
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
  expect(host.textContent).toContain("0 个 AI神经元");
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
