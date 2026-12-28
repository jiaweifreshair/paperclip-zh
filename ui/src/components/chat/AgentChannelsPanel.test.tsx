// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatEndpoint, ChatProvider } from "@/api/chatEndpoints";
import { initializeLanguage } from "@/i18n/workbench";
import { AgentChannelsPanel } from "./AgentChannelsPanel";

const { list, settings } = vi.hoisted(() => ({ list: vi.fn(), settings: vi.fn() }));
vi.mock("@/api/chatEndpoints", () => ({ chatEndpointsApi: { list } }));
vi.mock("@/api/instanceSettings", () => ({ instanceSettingsApi: { getExperimental: settings } }));
vi.mock("@/lib/router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

const providers: ChatProvider[] = ["agentmail", "github", "slack", "discord", "microsoft-teams", "telegram", "imessage-photon", "speko"];
const channels = providers.map((provider): ChatEndpoint => ({
  id: provider,
  provider, companyId: "org", assignedAgentId: "one", assignedAgentName: "One",
  botLabel: provider + "-label", status: "active", publicationMode: "explicit",
  allowUnlinkedPeople: false, allowDirectMessages: true, requireAtMention: true, allowGroupChats: false,
  setup: { step: "complete", authorizationUrl: "private-setup-url" },
}));
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

function mount(managed = true, enabled = true, language = "zh-CN") {
  vi.stubEnv("MODE", managed ? "organization" : "production");
  window.localStorage.setItem("paperclip.workbench.language", language);
  initializeLanguage();
  settings.mockResolvedValue({ enableChatConnectors: enabled });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(container);
  flushSync(() => root.render(
    <QueryClientProvider client={client}>
      <AgentChannelsPanel agentId="one" companyId="org" />
    </QueryClientProvider>,
  ));
}

afterEach(() => {
  root.unmount();
  client.clear();
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("shows all eight requirements and authorized settings without offering blocked organization writes", async () => {
  list.mockResolvedValue([
    ...channels,
    { ...channels[0], id: "other", assignedAgentId: "two" },
    { ...channels[1], id: "old", status: "archived" },
    { ...channels[2], id: "foreign", companyId: "elsewhere" },
  ]);
  mount();
  await vi.waitFor(() => expect(container.querySelectorAll('a[href$="/activity"]')).toHaveLength(8));
  expect(list).toHaveBeenCalledWith("org");
  expect(container.querySelector("details")?.querySelectorAll("dt")).toHaveLength(8);
  expect(container.querySelector('a[href="/apps"]')).toBeTruthy();
  expect(container.querySelector('a[href*="chatAgentId"], a[href$="/settings"]')).toBeNull();
  expect(container.innerHTML).not.toContain("private-setup-url");
  expect(container.textContent).toContain("组织版仅支持查看");
  expect(container.textContent).toContain("已启用");
  expect(container.textContent).toContain("允许未绑定用户否");
  expect(container.textContent).toContain("允许私信是");
  expect(container.textContent?.match(/允许私信/g)).toHaveLength(5);
  expect(container.textContent?.match(/允许群聊否/g)).toHaveLength(1);
  expect(container.textContent?.match(/频道发起时需提及机器人是/g)).toHaveLength(1);
  expect(container.textContent).toContain("明确指示后发布");
  expect(container.textContent).not.toMatch(/Channels|Provider identity|Open connection|active/);
});

it("keeps disabled providers documented while respecting the instance visibility gate", async () => {
  list.mockResolvedValue(channels);
  mount(true, false, "en");
  await vi.waitFor(() => expect(container.querySelectorAll('a[href$="/activity"]')).toHaveLength(2));
  expect(container.textContent).toContain("Requires experimental channels");
  expect(container.textContent).toContain("Telegram");
  expect(container.textContent).not.toContain("telegram-label");
  expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/);
});

it("preserves native setup and connection settings", async () => {
  list.mockResolvedValue(channels);
  mount(false, true, "en");
  await vi.waitFor(() => expect(container.querySelectorAll('a[href$="/settings"]')).toHaveLength(8));
  expect(container.querySelector('a[href="/apps?chatAgentId=one"]')).toBeTruthy();
  expect(container.textContent).not.toContain("Read-only");
});

it("distinguishes a denied read from an empty channel list", async () => {
  list.mockRejectedValue({ status: 403 });
  mount();
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("连接查看权限"));
  expect(container.textContent).not.toContain("暂无可见的渠道");
});

it("can retry a failed read and only then show the empty state", async () => {
  list.mockRejectedValueOnce({ status: 500 }).mockResolvedValue([]);
  mount();
  await vi.waitFor(() => expect(container.querySelector("button")?.textContent).toBe("重试"));
  container.querySelector("button")!.click();
  await vi.waitFor(() => expect(container.textContent).toContain("暂无可见的渠道"));
  expect(list).toHaveBeenCalledTimes(2);
});
