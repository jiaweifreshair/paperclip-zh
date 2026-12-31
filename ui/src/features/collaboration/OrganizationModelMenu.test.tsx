// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarProvider, useSidebar } from "../../context/SidebarContext";
import { initializeLanguage } from "../../i18n/workbench";
import { OrganizationModelMenu } from "./OrganizationModelMenu";

vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({ selectedCompany: { issuePrefix: "ZM" } }),
}));
vi.mock("@/components/IssueLinkQuicklook", () => ({
  IssueLinkQuicklook: () => null,
}));

const companyId = "323336aa-29ec-49b2-bf97-27eedc908669";
const agentId = "17a93591-3c94-4d03-ab8b-21904db89420";
const ready = { companyId, agentId, provider: "97api", model: "example-chat" };
const preference = "paperclip.workbench.language";

function SidebarProbe() {
  const { sidebarOpen, toggleSidebar } = useSidebar();
  const { pathname } = useLocation();
  return (
    <>
      <output data-path={pathname} data-open={sidebarOpen} />
      {!sidebarOpen && <button onClick={toggleSidebar}>Show sidebar</button>}
      {sidebarOpen && <OrganizationModelMenu companyId={companyId} />}
    </>
  );
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((node) =>
    node.textContent?.includes(label),
  );

function click(label: string) {
  const target = button(label);
  expect(target?.disabled).toBe(false);
  act(() => target!.click());
}

describe("organization model menu", () => {
  let root: Root;
  let container: HTMLDivElement;
  let client: QueryClient;
  let previousLanguage: string | null;
  const request = vi.fn();

  beforeEach(() => {
    previousLanguage = localStorage.getItem(preference);
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      addEventListener() {},
      removeEventListener() {},
    }));
    client = new QueryClient();
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    container.remove();
    vi.unstubAllGlobals();
    request.mockReset();
    if (previousLanguage === null) localStorage.removeItem(preference);
    else localStorage.setItem(preference, previousLanguage);
    initializeLanguage();
  });

  function open(language: "zh-CN" | "en", mobile: boolean) {
    vi.stubGlobal("innerWidth", mobile ? 390 : 1280);
    localStorage.setItem(preference, language);
    initializeLanguage();
    act(() =>
      root.render(
        <MemoryRouter initialEntries={["/ZM/routines"]}>
          <QueryClientProvider client={client}>
            <SidebarProvider>
              <SidebarProbe />
            </SidebarProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    );
    if (mobile) click("Show sidebar");
    expect(request).not.toHaveBeenCalled();
    click(language === "en" ? "Connect a model" : "连接模型");
    expect(document.querySelector("input")).toBeNull();
    expect(container.querySelector("output")?.dataset.path).toBe(
      "/ZM/routines",
    );
  }

  it.each([
    ["打开通用对话", "/ZM/chats/" + agentId, false],
    ["配置协同任务模型", "/ZM/agents/" + agentId + "/runtime", true],
    ["暂时跳过", "/ZM/dashboard", true],
  ] as const)(
    "navigates from %s without submitting a task or a message",
    async (label, path, mobile) => {
      request.mockResolvedValueOnce(Response.json(ready));
      open("zh-CN", mobile);
      await vi.waitFor(() => expect(button("97API")).toBeDefined());
      expect(button("第三方 API Key")).toBe(button("97API"));
      expect(document.body.textContent).toContain("对话模型 · example-chat");
      expect(document.body.textContent).toContain(
        "任务设置不会改变「通用」对话使用的模型",
      );
      expect(document.body.textContent).not.toContain("草稿");
      click(label);
      expect(container.querySelector("output")?.dataset).toMatchObject({
        path,
        open: String(!mobile),
      });
      expect(button("暂时跳过")).toBeUndefined();
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith(
        "/api/organization-model-chat",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ companyId }),
        }),
      );
    },
  );

  it("uses the English labels and closes the mobile sidebar on chat navigation", async () => {
    request.mockResolvedValueOnce(Response.json(ready));
    open("en", true);
    await vi.waitFor(() => expect(button("Open General chat")).toBeDefined());
    expect(button("Configure the task model")).toBeDefined();
    expect(button("Skip for now")).toBeDefined();
    expect(document.body.textContent).toContain(
      "Your organization manages the API key.",
    );
    click("Open General chat");
    expect(container.querySelector("output")?.dataset).toMatchObject({
      path: "/ZM/chats/" + agentId,
      open: "false",
    });
  });

  it("hides both destinations for another organization's response and still permits skipping", async () => {
    request.mockResolvedValueOnce(
      Response.json({ ...ready, companyId: "other" }),
    );
    open("zh-CN", false);
    await vi.waitFor(() => expect(button("重新检查")).toBeDefined());
    expect(button("打开通用对话")).toBeUndefined();
    expect(button("配置协同任务模型")).toBeUndefined();
    click("暂时跳过");
    expect(container.querySelector("output")?.dataset.path).toBe(
      "/ZM/dashboard",
    );
  });
});
