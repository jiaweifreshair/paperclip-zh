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

async function render() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  api.get.mockResolvedValue({ companyId: "org", plans: [] });
  api.post.mockImplementation(async (path: string) => {
    const key = path.split("/").at(-1)!;
    if (errors.has(key)) throw errors.get(key);
    if (key === "flows") return { data: { cases: [item], definitions: [] } };
    if (key === "flow-detail") return { data: { case: item, steps: [] } };
    return { data: { identities: [], admins: [], memberRoles: [], feishuSources: [] } };
  });
  root = createRoot(host);
  await act(async () => {
    root.render(<QueryClientProvider client={client}><MemoryRouter><BusinessFlows /></MemoryRouter></QueryClientProvider>);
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
  await act(async () => { button("AI神经元 0").click(); });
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
