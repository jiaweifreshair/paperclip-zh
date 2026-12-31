// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ReactNode } from "react";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { initializeLanguage } from "@/i18n/workbench";
import { ManagedBoardSidebar } from "../features/collaboration/ManagedBoard";
import { OrganizationAccess } from "../features/collaboration/OrganizationAccess";
import PersonalAssistant from "./PersonalAssistant";

// ManagedBoard reads the build mode when its module loads.
vi.hoisted(() => {
  vi.stubEnv("MODE", "organization");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const board = vi.hoisted(() => ({
  company: { id: "company-a", issuePrefix: "ACME", name: "测试组织" },
  prefix: "ACME",
  crumbs: vi.fn(),
}));
vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({
    selectedCompanyId: board.company.id,
    selectedCompany: board.company,
  }),
}));
vi.mock("@/context/BreadcrumbContext", () => ({
  useBreadcrumbs: () => ({ setBreadcrumbs: board.crumbs }),
}));
vi.mock("@/context/DialogContext", () => ({
  useDialogActions: () => ({ openNewIssue: vi.fn() }),
}));
vi.mock("@/lib/router", () => ({
  useLocation: () => ({ pathname: "/ACME/assistant", search: "" }),
  useParams: () => ({ companyPrefix: board.prefix }),
}));
vi.mock("@/components/SidebarNavItem", () => ({
  SidebarNavItem: ({
    to,
    label,
    iconNode,
  }: {
    to: string;
    label: string;
    iconNode?: ReactNode;
  }) => (
    <a href={to}>
      {iconNode}
      {label}
    </a>
  ),
}));
vi.mock("@/components/ZhimaiBrand", () => ({
  SidebarBrand: () => null,
  ZhimaiBrand: () => null,
}));
vi.mock("@/i18n/LanguagePicker", () => ({ LanguagePicker: () => null }));
vi.mock("@/features/collaboration/OrganizationModelMenu", () => ({
  OrganizationModelMenu: () => null,
}));
vi.mock("@/features/collaboration/GanglionEditor", () => ({
  GanglionEditor: () => null,
}));
vi.mock("@/features/collaboration/Workspace.jsx", () => ({
  Workspace: () => null,
}));

let root: Root;
const host = document.createElement("div");
const link = () => host.querySelector('a[href="/assistant"]');
const panel = () => host.querySelector("h1")?.nextElementSibling?.shadowRoot;
const actor = {
  person: "a",
  companyId: board.company.id,
  prefix: board.company.issuePrefix,
  tenant: 7,
  admin: true,
};
afterEach(() => {
  root?.unmount();
  host.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  board.prefix = "ACME";
});

function render({
  showPage = true,
  enabled = true,
  status = 200,
  switched = false,
} = {}) {
  initializeLanguage();
  const calls: string[] = [];
  const state = {
    actor,
    key: "account-a",
    profile: "星鳐同伴",
    enabled,
    status,
  };
  const request = vi.fn(async (url: string, options: RequestInit) => {
    const data = JSON.parse(String(options.body));
    if (url === "/api/organization-profile") {
      if (switched && calls.includes("availability"))
        return Response.json({ ...state.actor, person: "b" });
      return Response.json(state.actor);
    }
    expect(url).toBe("/api/assistant");
    expect(options).toMatchObject({
      method: "POST",
      redirect: "error",
      cache: "no-store",
      credentials: "same-origin",
    });
    expect(data).toMatchObject({ view: "admin", companyId: actor.companyId });
    calls.push(data.action);
    if (data.action === "availability")
      return Response.json({ enabled: state.enabled, accountKey: state.key });
    expect(data).toMatchObject({ action: "home", accountKey: state.key });
    if (state.status !== 200) return new Response("", { status: state.status });
    return Response.json({
      enabled: true,
      accountKey: state.key,
      profile: { name: state.profile, style: "standard" },
      tasks: [],
      memories: [],
      projects: [],
      events: [],
    });
  });
  vi.stubGlobal("fetch", request);
  root = createRoot(host);
  flushSync(() =>
    root.render(
      <OrganizationAccess>
        <ManagedBoardSidebar />
        {showPage && <PersonalAssistant />}
      </OrganizationAccess>,
    ),
  );
  return { state, calls, request };
}

it("shows Xingyao as a board link without preloading personal data or workspace state", async () => {
  const { calls } = render({ showPage: false });
  await vi.waitFor(() => expect(link()?.textContent).toBe("星鳐"));
  expect(link()?.querySelector("img")?.src).toContain("favicon.svg?v=xingyao2");
  expect(calls).toEqual(["availability"]);
});

it("does not hydrate a disabled user's home even from a direct URL", async () => {
  const { calls } = render({ enabled: false });
  await vi.waitFor(() =>
    expect(host.textContent).toContain("当前账号暂时无法使用星鳐"),
  );
  expect(link()).toBeNull();
  expect(calls).toEqual(["availability"]);
});

it("rejects an account switch between directory login and the availability response", async () => {
  const { calls } = render({ switched: true });
  await vi.waitFor(() =>
    expect(host.textContent).toContain("当前账号暂时无法使用星鳐"),
  );
  expect(link()).toBeNull();
  expect(calls).toEqual(["availability"]);
});

it("keeps other organizations out of private views", async () => {
  board.prefix = "OTHER";
  const { calls } = render();
  await vi.waitFor(() => expect(calls).toEqual(["availability"]));
  expect(panel()).toBeFalsy();
});

it("discards the old session when hidden and revalidates the new identity before showing its home", async () => {
  const { state, calls } = render();
  await vi.waitFor(() => expect(panel()?.textContent).toContain("星鳐同伴"));
  expect(board.crumbs).toHaveBeenCalledWith([{ label: "星鳐" }]);
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  flushSync(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(link()).toBeNull();
  expect(panel()).toBeFalsy();
  state.actor = { ...actor, person: "b" };
  state.profile = "另一个账号的总助";
  state.key = "account-b";
  visibility.mockReturnValue("visible");
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(panel()?.textContent).toContain(state.profile));
  expect(panel()?.textContent).not.toContain("星鳐同伴");
  expect(calls.filter((op) => op === "home")).toHaveLength(2);
});

it.each([401, 403])(
  "revokes the link and the panel on HTTP %i",
  async (status) => {
    const { calls } = render({ status });
    await vi.waitFor(() => expect(calls).toContain("home"));
    await vi.waitFor(() => expect(link()).toBeNull());
    expect(panel()).toBeFalsy();
  },
);
