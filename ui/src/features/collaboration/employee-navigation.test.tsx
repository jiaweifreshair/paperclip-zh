// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://127.0.0.1:43129/"}
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initializeLanguage } from "@/i18n/workbench";
import { ManagedCollaboration } from "./ManagedBoard";
import { OrganizationAccess } from "./OrganizationAccess";

const mount = document.createElement("div");
document.body.append(mount);
let root: ReturnType<typeof createRoot>;

afterEach(() => {
  root.unmount();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps the embedded CMP route and all employee agency actions for the 733 directory", async () => {
  vi.stubEnv("VITE_ZHIMAI_TRIAL_TENANT", "733");
  const route = "/CMP/business-flows?tab=collaboration&taskLocale=zh-CN";
  window.history.replaceState(null, "", route);
  initializeLanguage();
  const companyId = "f0de733f-ffaa-413a-8556-f9c07a817c71";
  const identity = { companyId, tenant: 733, person: "owner", admin: false };
  const stores = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), code: "DP" + i, name: "店铺" + i, merchant: "商家" + i,
    owner: "owner", ownerName: "负责人", active: true, canStart: true, rev: 1,
  }));
  const tasks = Array.from({ length: 30 }, (_, i) => ({
    id: "job" + i, store: stores[i % 10].id, storeName: stores[i % 10].name, period: "2026-12-28", owner: "owner",
    title: "测试任务" + i, actions: [], candidates: [], trace: [], history: [], slots: [],
    phase: "ready", kind: "live", values: [500, 300, 10], due: "2027-01-01",
  }));
  const state = {
    rehearsal: true, organization: "演练", me: { name: "负责人" }, admin: false,
    tasks: [], neurons: [], resources: [{ name: "直播运营", scene: "unit_live", leadRole: "live", canStart: true, rev: 2, duties: ["owners"] }],
    agency: { stores, tasks, canManage: false, labels: { live: "直播转化" }, fields: { live: ["曝光", "进房", "支付"] } },
  };
  const api = vi.fn(async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    expect(body.companyId).toBe(companyId);
    if (url.endsWith("/profile")) return Response.json(identity);
    expect(body.view).toBe("client");
    return Response.json(url.endsWith("/state") ? state : { id: "job0", ids: ["job0"] });
  });
  vi.stubGlobal("fetch", api);
  root = createRoot(mount);
  flushSync(() => root.render(<OrganizationAccess><b>管理端</b></OrganizationAccess>));
  const view = () => mount.firstElementChild?.shadowRoot;
  await vi.waitFor(() => expect(view()?.querySelectorAll("[data-job]")).toHaveLength(30));
  expect(location.pathname + location.search).toBe(route);
  const panel = view()!;
  const nav = [...panel.querySelectorAll<HTMLButtonElement>("aside nav button")];
  expect(nav.map(x => x.textContent)).toEqual([
    "任务中心", "待我处理", "商家管理", "人效统计", "交付记录", "神经节", "神经元", "原案卷",
  ]);
  expect(panel.querySelector("a[href], header nav")).toBeNull();
  const click = (button: HTMLButtonElement) => flushSync(() => button.click());
  click(panel.querySelector<HTMLButtonElement>('[data-job="job18"]')!);
  click(nav[2]);
  expect(panel.querySelectorAll(".shopTable tbody tr")).toHaveLength(10);
  expect(panel.querySelector("main")?.textContent).not.toContain("新增商家");
  click(nav[6]);
  expect(panel.querySelector(".ip")?.getAttribute("src")).toContain("live.svg");
  click(nav[0]);
  expect(panel.querySelector(".shopDetail h2")?.textContent).toBe("测试任务18");
  click(panel.querySelector<HTMLButtonElement>(".shopCenter .dark")!);
  click([...panel.querySelectorAll<HTMLButtonElement>("form button")].find(x => x.textContent?.includes("批量"))!);
  const input = panel.querySelector("textarea")!;
  expect(input.placeholder).toContain("直播转化");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input,
    "DP0,直播转化,直播运营,3000,600,30\nDP1,live,直播运营,3000,600,30");
  flushSync(() => { input.dispatchEvent(new Event("input", { bubbles: true })); });
  panel.querySelector("form")!.requestSubmit();
  await vi.waitFor(() => expect(api.mock.calls.some(([url]) => url.endsWith("/dispatch"))).toBe(true));
  const dispatch = api.mock.calls.find(([url]) => url.endsWith("/dispatch"))!;
  expect(JSON.parse(String(dispatch[1].body)).items).toMatchObject([
    { store: "0", kind: "live" }, { store: "1", kind: "live" },
  ]);
});

it.each([733, 734])("keeps the CMP administration page scoped to tenant 733 (received %i)", async tenant => {
  vi.stubEnv("VITE_ZHIMAI_TRIAL_TENANT", "733");
  const route = "/CMP/business-flows?tab=sources";
  window.history.replaceState(null, "", route);
  const profile = vi.fn(async () => Response.json({
    companyId: "f0de733f-ffaa-413a-8556-f9c07a817c71", tenant, person: "admin", admin: true,
  }));
  vi.stubGlobal("fetch", profile);
  root = createRoot(mount);
  flushSync(() => root.render(<OrganizationAccess><b>管理端</b></OrganizationAccess>));
  await vi.waitFor(() => expect(mount.textContent).toContain(tenant === 733 ? "管理端" : "请登录组织账号"));
  expect(mount.querySelector("b") !== null).toBe(tenant === 733);
  expect(location.pathname + location.search).toBe(route);
  expect(profile).toHaveBeenCalledExactlyOnceWith(
    "http://127.0.0.1:46377/haohu/api/profile",
    expect.objectContaining({ method: "POST", credentials: "include" }),
  );
});

function setup({ employee, language, task = {}, practice = true }: {
  employee: boolean; language: string; task?: Record<string, unknown>; practice?: boolean;
}) {
  window.localStorage.setItem("paperclip.workbench.language", language);
  initializeLanguage();
  const tasks = ["11111111", "22222222"].map((id) => ({
    id, title: id, phase: "accepted", round: 1, rev: 3, actions: [],
    memory: "test", trace: [{ label: "验收通过", actor: "test", note: id }],
    ...task,
  }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    organization: "Example", me: { name: "Ada" }, admin: !employee, practice,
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

const draft = { label: "汇总交付", round: 1, note: "茶饮旧稿" };
const revision = { label: "汇总交付", round: 2, note: "展示收纳篮" };
const signed = { label: "验收通过", round: 2, note: "准予归档" };
const history = [draft, { label: "退回修改", round: 1, note: "商品不符" }];
async function receipt(employee: boolean, task: Record<string, unknown>) {
  const view = setup({ employee, language: "zh-CN", task, practice: employee });
  await vi.waitFor(() => expect(view()?.querySelector("nav button")).toBeTruthy());
  flushSync(() => view()!.querySelectorAll<HTMLButtonElement>("nav button")[4].click());
  return view()!.querySelector(".detail")!;
}

it.each([true, false])("keeps rejected drafts only in task history (employee=%s)", async employee => {
  const detail = await receipt(employee, {
    round: 2, memory: "[内容策划] 正式交付已验收：准予归档",
    evidence: "D01: 茶饮旧稿 | D01: 展示收纳篮", trace: [...history, revision, signed],
  });
  const result = detail.querySelector(".callout")!.textContent;
  expect(result).toContain("本轮已验收成果");
  expect(result).toContain(revision.note);
  expect(result).toContain(signed.note);
  expect(result).not.toContain(draft.note);
  expect(detail.querySelector(".trace")?.textContent).toContain(draft.note);
});

it("preserves an independent rationale alongside the final summary", async () => {
  const detail = await receipt(true, {
    round: 2, evidence: "图文已与门店清单核实", trace: [...history, revision, signed],
  });
  expect(detail.querySelector(".callout")?.textContent).toContain(revision.note);
  expect(detail.querySelector(".callout")?.textContent).toContain("图文已与门店清单核实");
});

it.each([[draft], [...history], [...history, revision, revision]])(
  "does not infer a result from a first pass, missing or ambiguous summary %#",
  async (...trace) => {
    const round = trace.length === 1 ? 1 : 2;
    const detail = await receipt(true, {
      round, evidence: "原始依据", trace: [...trace, { ...signed, round }],
    });
    const result = detail.querySelector(".callout")!.textContent;
    expect(result).toContain("原始依据");
    expect(result).not.toContain("本轮已验收成果");
  },
);

it("preserves line breaks when a reviewer supplies a corrected script", async () => {
  const view = setup({
    employee: true, language: "zh-CN",
    task: { phase: "review", actions: ["return", "review"], memory: null },
  });
  const editor = () => view()?.querySelector<HTMLTextAreaElement>('[aria-label="处理意见"]');
  await vi.waitFor(() => expect(editor()).toBeTruthy());
  const note = "开场：镜头里是什么？\n镜头：俯拍桌面。";
  editor()!.value = note;
  expect(editor()!.value).toBe(note);
  expect(editor()!.maxLength).toBe(500);
});
