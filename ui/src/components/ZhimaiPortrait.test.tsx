// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { appearanceForPalette, type AgentAppearance } from "@paperclipai/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentAvatar } from "./AgentAvatar";
import { AgentCharacter } from "./AgentCharacter";
import { ZhimaiPortrait } from "./ZhimaiPortrait";
import { SidebarBrand } from "./ZhimaiBrand";

type TestSeat = {
  role: string;
  working: boolean;
  waiting?: boolean;
  agent: { appearance?: AgentAppearance };
};
const seats = vi.hoisted(() => new Map<string, TestSeat>());
vi.mock("@/context/ZhimaiSeats", () => ({
  useZhimaiSeat: (id?: string) => id && seats.get(id),
}));

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const render = (node: ReactNode) => act(() => root.render(node));
const portrait = () => container.querySelector("[data-slot=zhimai-portrait]");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  seats.clear();
  delete document.documentElement.dataset.crewMotion;
  localStorage.removeItem("zhimai.crew.motion");
  vi.unstubAllGlobals();
});

it("identifies the collaboration workspace and describes its task and review workflow", async () => {
  const { initializeLanguage } = await import("@/i18n/workbench");
  initializeLanguage();
  render(<SidebarBrand />);
  const brand = container.querySelector('[role="img"][aria-label="智脉 · 智能协同"]');
  expect(brand?.textContent).toBe("智脉智能协同");
  expect(brand?.getAttribute("title")).toBe("分配任务，协调多个神经元，复核并验收成果。");
  expect(brand?.getAttribute("aria-description")).toBe(brand?.getAttribute("title"));
  expect(brand?.querySelector("img")?.getAttribute("src")).toBe("/favicon.svg?v=xingyao2");
});

it("renders a separate locally bundled illustration for each of the nine positions", () => {
  const roles = ["ops", "risk", "finance", "product", "creative", "media", "live", "care", "logistics"];
  render(roles.map((role) => <ZhimaiPortrait key={role} role={role} label={role} />));
  const marks = [...container.querySelectorAll("[data-seat]")];
  expect(marks.map((el) => el.getAttribute("aria-label"))).toEqual(roles);
  const sources = marks.map((el) => el.querySelector("img")!.src);
  expect(new Set(sources).size).toBe(9);
  for (const src of sources) {
    expect(new URL(src).pathname).toMatch(/\.svg$/);
    expect(new URL(src).hash).toBe("#idle");
  }
  expect(container.querySelector(".zm-portrait-badge")).toBeNull();
  expect(marks.every((el) => el.getAttribute("data-activity") === "idle")).toBe(true);
});

it("follows the bound ID even on a rename, updates live state and releases the portrait on removal", () => {
  const agent = { id: "bound", name: "同名" };
  seats.set(agent.id, { role: "finance", working: true, agent: {} });
  render(<AgentCharacter agent={agent} label="财务" />);
  expect(portrait()?.getAttribute("data-activity")).toBe("working");
  expect(portrait()?.querySelector("img")?.src).toMatch(/#work$/);
  expect(container.querySelector("canvas")).toBeNull();
  seats.set(agent.id, { role: "creative", working: false, waiting: true, agent: {} });
  render(<AgentCharacter agent={{ ...agent, name: "改名" }} motion="still" />);
  expect(portrait()?.getAttribute("data-seat")).toBe("creative");
  expect(portrait()?.getAttribute("data-activity")).toBe("waiting");
  expect(portrait()?.getAttribute("data-motion")).toBe("still");
  expect(portrait()?.querySelector("img")?.src).toMatch(/#still$/);
  render(<AgentAvatar agent={{ id: "elsewhere", name: agent.name }} />);
  expect(portrait()).toBeNull();
  seats.delete(agent.id);
  render(<AgentAvatar agent={agent} />);
  expect(portrait()).toBeNull();
  expect(container.querySelector("img")?.src).toContain("/api/agent-avatars/");
});

it("pauses and resumes every portrait on dashboard and system preference changes without changing activity", async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  const add = vi.spyOn(media, "addEventListener");
  const remove = vi.spyOn(media, "removeEventListener");
  vi.stubGlobal("matchMedia", () => media);
  const poses = () => [...container.querySelectorAll("img")].map((img) => new URL(img.src).hash);
  render(<><ZhimaiPortrait role="care" waiting /><ZhimaiPortrait role="ops" working /></>);
  expect(add).toHaveBeenCalledTimes(1);
  expect(poses()).toEqual(["#wait", "#work"]);
  await act(async () => { document.documentElement.dataset.crewMotion = "off"; });
  expect(poses()).toEqual(["#still", "#still"]);
  expect(portrait()?.getAttribute("data-activity")).toBe("waiting");
  media.matches = true;
  await act(async () => { document.documentElement.dataset.crewMotion = "on"; });
  expect(poses()).toEqual(["#still", "#still"]);
  media.matches = false;
  act(() => { media.dispatchEvent(new Event("change")); });
  expect(poses()).toEqual(["#wait", "#work"]);
  render(null);
  expect(remove).toHaveBeenCalledTimes(1);
});

it("honors the saved pause when the first page visited is an agent profile", () => {
  localStorage.setItem("zhimai.crew.motion", "off");
  render(<ZhimaiPortrait role="creative" working />);
  expect(portrait()?.querySelector("img")?.src).toMatch(/#still$/);
});

it("keeps different poses of the same character in separate image caches", () => {
  render(<>
    <ZhimaiPortrait role="risk" working />
    <ZhimaiPortrait role="risk" waiting />
    <ZhimaiPortrait role="risk" />
    <ZhimaiPortrait role="risk" motion="still" />
  </>);
  const urls = [...container.querySelectorAll("img")].map((img) => new URL(img.src));
  expect(urls.map((url) => url.hash)).toEqual(["#work", "#wait", "#idle", "#still"]);
  expect(new Set(urls.map((url) => url.pathname)).size).toBe(1);
  expect(new Set(urls.map((url) => url.search)).size).toBe(4);
});

it("prefers uploaded avatars and never guesses unknown roles from display names", () => {
  const id = "bound";
  const appearance = {
    ...appearanceForPalette("deep-tide"),
    customAvatarAssetId: "22222222-2222-4222-8222-222222222222",
  };
  seats.set(id, { role: "ops", working: false, agent: { appearance } });
  render(<AgentCharacter agent={{ id, appearance }} />);
  expect(portrait()).toBeNull();
  expect(container.querySelector("img")?.src).toContain("/api/assets/" + appearance.customAvatarAssetId);
  render(<AgentAvatar agent={{ id }} />);
  expect(container.querySelector("img")?.src).toContain("/api/assets/" + appearance.customAvatarAssetId);
  seats.set(id, { role: "constructor", working: true, agent: {} });
  render(<AgentAvatar agent={{ id, name: "运营总助" }} />);
  expect(portrait()).toBeNull();
});

it("keeps the role badge when its artwork is unavailable and recovers when the role changes", () => {
  render(<ZhimaiPortrait role="ops" />);
  act(() => { portrait()?.querySelector("img")?.dispatchEvent(new Event("error")); });
  expect(portrait()?.querySelector("img")).toBeNull();
  expect(portrait()?.querySelector("svg")).not.toBeNull();
  render(<ZhimaiPortrait role="risk" />);
  expect(portrait()?.querySelector("img")).not.toBeNull();
});
