// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initializeLanguage } from "@/i18n/workbench";
import { ManagedCollaboration } from "./ManagedBoard";

const mount = document.createElement("div");
document.body.append(mount);
let root: ReturnType<typeof createRoot>;

afterEach(() => {
  root.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function setup({ employee, language }: { employee: boolean; language: string }) {
  window.localStorage.setItem("paperclip.workbench.language", language);
  initializeLanguage();
  const tasks = ["11111111", "22222222"].map((id) => ({
    id, title: id, phase: "accepted", round: 1, rev: 3, actions: [],
    memory: "test", trace: [{ label: "验收通过", actor: "test", note: id }],
  }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    organization: "Example", me: { name: "Ada" }, admin: !employee, practice: true,
    tasks, merchants: [], resources: [], neurons: [], people: [], departments: [],
  })));
  root = createRoot(mount);
  flushSync(() => root.render(
    <ManagedCollaboration
      companyId="one" inlineEmployee={employee} embedded={employee}
      groupView={false} taskId={employee ? null : tasks[0].id}
      edit={null} start={null} onChanged={() => {}}
    />,
  ));
  return () => mount.firstElementChild?.shadowRoot;
}

it.each(["zh-CN", "en"])("keeps the employee navigation and current receipt in %s", async (language) => {
  const view = setup({ employee: true, language });
  await vi.waitFor(() => expect(view()?.querySelector("aside nav")).toBeTruthy());
  const sidebar = view()!.querySelector("aside")!;
  const buttons = [...sidebar.querySelectorAll("nav button")];
  expect(buttons.map((b) => b.textContent)).toEqual(language === "en"
    ? ["My tasks", "My inbox", "Agent teams", "Agents", "Acceptance history"]
    : ["我的任务", "待我处理", "神经节", "神经元", "验收记录"]);
  expect(view()!.querySelector("header nav, .operations, .people")).toBeNull();
  const select = (i: number) => flushSync(() => (buttons[i] as HTMLButtonElement).click());
  select(4);
  flushSync(() => view()!.querySelectorAll<HTMLButtonElement>(".list button")[1].click());
  select(3);
  select(4);
  expect(buttons[4].getAttribute("aria-current")).toBe("page");
  expect(view()!.querySelector(".detail")?.textContent).toContain("22222222");
  expect(view()!.querySelector("aside")).toBe(sidebar);
});

it("keeps administrator tabs separate from the employee sidebar", async () => {
  const view = setup({ employee: false, language: "zh-CN" });
  await vi.waitFor(() => expect(view()?.querySelector("header nav")).toBeTruthy());
  expect(view()!.querySelector("aside.employee-sidebar")).toBeNull();
  expect(view()!.querySelector("header nav")?.textContent).toContain("商家管理");
});
