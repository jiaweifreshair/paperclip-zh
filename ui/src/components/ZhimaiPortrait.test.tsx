// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { appearanceForPalette, type AgentAppearance } from "@paperclipai/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentAvatar } from "./AgentAvatar";
import { AgentCharacter } from "./AgentCharacter";
import { ZhimaiPortrait } from "./ZhimaiPortrait";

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
  vi.unstubAllGlobals();
});

it("renders a distinct role badge for each of the nine seats using the four local sprite sheets", () => {
  const roles = ["ops", "risk", "finance", "product", "creative", "media", "live", "care", "logistics"];
  render(roles.map((role) => <ZhimaiPortrait key={role} role={role} label={role} />));
  const marks = [...container.querySelectorAll("[data-seat]")];
  expect(marks.map((el) => el.getAttribute("aria-label"))).toEqual(roles);
  expect(new Set(marks.map((el) => el.querySelector("svg")?.innerHTML)).size).toBe(9);
  expect(new Set(marks.map((el) => el.querySelector("img")?.src)).size).toBe(4);
  expect(marks.every((el) => el.getAttribute("data-activity") === "idle")).toBe(true);
});

it("follows the bound ID even on a rename, updates live state and releases the portrait on removal", () => {
  const agent = { id: "bound", name: "同名" };
  seats.set(agent.id, { role: "finance", working: true, agent: {} });
  render(<AgentCharacter agent={agent} label="财务" />);
  expect(portrait()?.getAttribute("data-activity")).toBe("working");
  expect(container.querySelector("canvas")).toBeNull();
  seats.set(agent.id, { role: "creative", working: false, waiting: true, agent: {} });
  render(<AgentCharacter agent={{ ...agent, name: "改名" }} motion="still" />);
  expect(portrait()?.getAttribute("data-seat")).toBe("creative");
  expect(portrait()?.getAttribute("data-activity")).toBe("waiting");
  expect(portrait()?.getAttribute("data-motion")).toBe("still");
  render(<AgentAvatar agent={{ id: "elsewhere", name: agent.name }} />);
  expect(portrait()).toBeNull();
  seats.delete(agent.id);
  render(<AgentAvatar agent={agent} />);
  expect(portrait()).toBeNull();
  expect(container.querySelector("img")?.src).toContain("/api/agent-avatars/");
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
