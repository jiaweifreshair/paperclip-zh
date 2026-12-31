// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://org.example.invalid/ZM/business-flows?tab=collaboration","pretendToBeVisual":true}
import { afterEach, expect, it, vi } from "vitest";
import { installAssistantWidget, taskRoute } from "./LegacyAssistant";

const path = "/ZM/business-flows?tab=collaboration";
const host = () => document.getElementById("zhimai-assistant-widget-v1");
const panel = () => host()?.shadowRoot;
const actor = { prefix: "ZM", companyId: "org", person: "member", admin: false, tenant: 1001 };
const home = { enabled: true, projects: [], memories: [], canDispatch: false };
let stop: () => void;
afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
  history.replaceState(null, "", path);
});

function navigate(to: string) {
  history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

it("allows only the scoped HTTPS collaboration view and known locale variants", () => {
  for (const suffix of ["", "&view=groups", "&taskLocale=en", "&taskLocale=zh-CN"]) {
    expect(taskRoute(new URL(path + suffix, location.href))).toBe(true);
  }
  for (const address of [
    "http://org.example.invalid" + path, "https://other.example" + path,
    "/ZM/chats", "/a/b/business-flows?tab=collaboration", path + "&tab=other", path + "&unexpected=1",
    path + "#redirect", path + "&taskLocale=fr", "/nuphos.html?tab=collaboration",
    "/%2fZM/business-flows?tab=collaboration", "/ZM/business-flows/?tab=collaboration",
  ]) {
    expect(taskRoute(new URL(address, location.href))).toBe(false);
  }
});

it("does not probe outside the route or mount when disabled", async () => {
  navigate("/ZM/chats");
  const api = vi.fn(async (url: string) => Response.json(url.endsWith("profile") ? actor : { enabled: false }));
  vi.stubGlobal("fetch", api);
  stop = installAssistantWidget();
  expect(api).not.toHaveBeenCalled();
  navigate(path);
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  expect(host()).toBeNull();
});

it.each([false, true])("supports existing paired and admin sessions and clears on navigation (admin=%s)", async (admin) => {
  navigate(admin ? path + "&view=groups" : path + "&taskLocale=zh-CN");
  const api = vi.fn(async (url: string, _init: RequestInit) =>
    Response.json(url.endsWith("profile") ? { ...actor, admin } : home));
  vi.stubGlobal("fetch", api);
  stop = installAssistantWidget();
  await vi.waitFor(() => expect(panel()?.querySelector(".assistant-trigger")).toBeTruthy());
  const [url, init] = api.mock.calls[1];
  expect(url).toBe("/api/assistant");
  expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error" });
  expect(JSON.parse(String(init.body))).toEqual({ companyId: "org", action: "availability", view: admin ? "admin" : "client" });
  expect(panel()?.querySelector("textarea")).toBeNull();
  navigate("/ZM/dashboard");
  expect(host()).toBeNull();
});

it("hides the legacy widget on account change", async () => {
  let person = actor.person;
  const api = vi.fn(async (url: string) => Response.json(url.endsWith("profile") ? { ...actor, person } : home));
  vi.stubGlobal("fetch", api);
  stop = installAssistantWidget();
  await vi.waitFor(() => expect(host()).toBeTruthy());
  person = "another";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(host()).toBeNull());
  expect(api.mock.calls.filter(([url]) => url === "/api/assistant")).toHaveLength(2);
});

it("discards a delayed profile result after leaving the task page", async () => {
  let reply!: (value: Response) => void;
  const response = new Promise<Response>((resolve) => { reply = resolve; });
  const api = vi.fn(() => response);
  vi.stubGlobal("fetch", api);
  stop = installAssistantWidget();
  navigate("/ZM/chats");
  reply(Response.json(actor));
  await response;
  expect(api).toHaveBeenCalledTimes(1);
  expect(host()).toBeNull();
});

it("opens in place and clears the draft on dismissal", async () => {
  // jsdom lacks modal dialog methods on some supported versions.
  const modal = HTMLDialogElement.prototype;
  const methods = { showModal: modal.showModal, close: modal.close };
  modal.showModal ??= function () { this.open = true; };
  modal.close ??= function () { this.open = false; this.dispatchEvent(new Event("close")); };
  try {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.endsWith("profile") ? actor : home)));
    stop = installAssistantWidget();
    await vi.waitFor(() => expect(panel()?.querySelector(".assistant-trigger")).toBeTruthy());
    panel()!.querySelector<HTMLButtonElement>(".assistant-trigger")!.click();
    await vi.waitFor(() => expect(panel()?.querySelector("dialog[open] textarea")).toBeTruthy());
    panel()!.querySelector<HTMLButtonElement>("dialog button[aria-label]")!.click();
    await vi.waitFor(() => expect(panel()?.querySelector("dialog")).toBeNull());
    expect(location.pathname + location.search).toBe(path);
    expect(panel()?.querySelector("textarea")).toBeNull();
  } finally {
    Object.assign(modal, methods);
  }
});

it("accepts other organization prefixes and tenants only when the profile matches", async () => {
  navigate("/TEAM-2/business-flows?tab=collaboration");
  const profile = { ...actor, prefix: "TEAM-2", tenant: 77 };
  const api = vi.fn(async (url: string) => Response.json(url.endsWith("profile") ? profile : home));
  vi.stubGlobal("fetch", api);
  stop = installAssistantWidget();
  await vi.waitFor(() => expect(host()).toBeTruthy());
  navigate(path);
  await vi.waitFor(() => expect(api.mock.calls).toHaveLength(4));
  expect(host()).toBeNull();
  expect(api.mock.calls.filter(([url]) => url === "/api/assistant")).toHaveLength(1);
});

it("uses the independent web session and binds the private home request to that login", async () => {
  navigate("/nuphos.html");
  let accountKey = "session-1";
  const api = vi.fn(async (url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body));
    return Response.json(url.endsWith("profile") ? actor :
      data.action === "availability" ? { enabled: true, accountKey } : { ...home, accountKey });
  });
  vi.stubGlobal("fetch", api);
  const modal = HTMLDialogElement.prototype;
  const original = modal.showModal;
  modal.showModal ??= function () { this.open = true; };
  try {
    stop = installAssistantWidget();
    await vi.waitFor(() => expect(panel()?.querySelector(".assistant-trigger")).toBeTruthy());
    panel()!.querySelector<HTMLButtonElement>(".assistant-trigger")!.click();
    await vi.waitFor(() => expect(panel()?.querySelector("textarea")).toBeTruthy());
    expect(api.mock.calls.every(([url]) => url.startsWith("/nuphos-api/"))).toBe(true);
    const actions = api.mock.calls.filter(([url]) => url.endsWith("/assistant"))
      .map(([, init]) => JSON.parse(String(init.body)));
    expect(actions).toEqual([
      { action: "availability", companyId: actor.companyId, view: "client" },
      { action: "home", accountKey, companyId: actor.companyId, view: "client" },
    ]);
    accountKey = "session-2";
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(host()).toBeNull());
  } finally {
    modal.showModal = original;
  }
});

it("never probes the admin API from the member-only web route", async () => {
  navigate("/nuphos.html");
  const api = vi.fn(async (url: string) => Response.json(url.endsWith("profile") ? { ...actor, admin: true } : home));
  vi.stubGlobal("fetch", api);
  stop = installAssistantWidget();
  await vi.waitFor(() => expect(api.mock.calls.length).toBeGreaterThan(0));
  expect(api.mock.calls.map(([url]) => url)).toEqual(["/nuphos-api/organization-profile"]);
  expect(host()).toBeNull();
});

it("falls back to a pilot home only on unsupported-action validation, never on 401 or 403", async () => {
  for (const status of [401, 403, 422]) {
    const api = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("profile")) return Response.json(actor);
      if (JSON.parse(String(init.body)).action === "availability")
        return Response.json({ error: "请检查助理操作参数。" }, { status });
      return Response.json(home);
    });
    vi.stubGlobal("fetch", api);
    stop = installAssistantWidget();
    await vi.waitFor(() => expect(api.mock.calls.length).toBeGreaterThanOrEqual(2));
    if (status === 422) await vi.waitFor(() => expect(host()).toBeTruthy());
    else expect(host()).toBeNull();
    const actions = api.mock.calls.filter(([url]) => url.endsWith("/assistant"))
      .map(([, init]) => JSON.parse(String(init.body)).action);
    expect(actions).toEqual(status === 422 ? ["availability", "home"] : ["availability"]);
    stop();
  }
});
