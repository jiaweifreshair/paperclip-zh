// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { initializeLanguage } from "@/i18n/workbench";
import { Workspace } from "./Workspace";

const mount = document.createElement("div");
document.body.append(mount);
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  root.unmount();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const project = { id: "demo", name: "Demo", documents: [{ id: "brief", title: "示例文档" }] };
const home = { enabled: true, projects: [project], memories: [], canDispatch: true };
const plan = {
  digest: "demo-digest", title: "示例标题", objective: "示例目标", acceptance: "示例验收",
  steps: [{ role: "测试", task: "检查提示" }], canDispatch: true,
  references: [{ kind: "memory", title: "个人偏好", excerpt: "本人私有示例" }],
};
const button = (name: string) => Array.from(mount.querySelectorAll("button"))
  .find((el) => el.textContent === name);
const click = (name: string) => flushSync(() => button(name)!.click());
const until = (name: string) => vi.waitFor(() => expect(button(name)).toBeTruthy());
function type(value: string) {
  const input = mount.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
  flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
}

async function setup(reply: (action: string, data: Record<string, unknown>) => unknown, {
  admin = false, practice = false, web = false, disabled = false, direct = false,
  identity = { person: "person", accountKey: "" },
} = {}) {
  vi.stubEnv("MODE", "organization");
  window.history.replaceState(null, "", web ? "/nuphos.html" : "/ZM/business-flows?tab=collaboration&taskLocale=zh-CN");
  initializeLanguage();
  const calls: Record<string, unknown>[] = [];
  const probes: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/state")) return Response.json({
      me: { id: "person", name: "演示成员" }, tasks: [], admin, practice,
      organization: "演示", resources: [], people: [], neurons: [], departments: [],
    });
    const data = JSON.parse(String(init.body));
    if (url.endsWith("/organization-profile")) return Response.json({
      person: identity.person, companyId: "company", admin,
    });
    if (data.action === "availability") {
      probes.push({ url, ...data });
      return Response.json({ enabled: !disabled, accountKey: identity.accountKey || undefined });
    }
    calls.push({ url, ...data });
    const result = await reply(data.action, data);
    return result instanceof Response ? result : Response.json(result);
  }));
  root = createRoot(mount);
  root.render(<Workspace companyId="company" edit={null} start={null} groupView={false} assistantRequested={direct}
    onChanged={() => {}} taskId="open" inlineEmployee={!admin} embedded={!admin && !web}
    Editor={admin ? () => <></> : undefined}
    employeeNav={[["tasks", "我的任务", () => null]]} />);
  await vi.waitFor(() => expect(mount.querySelector("nav")).toBeTruthy());
  if (!direct) expect(calls).toEqual([]);
  await vi.waitFor(() => expect(probes).toEqual(practice ? [] : [{
    action: "availability", view: admin ? "admin" : "client", companyId: "company",
    url: web ? "/nuphos-api/assistant" : "/api/assistant",
  }]));
  if (!practice && !disabled) {
    await until("星鳐");
    if (!direct) click("星鳐");
    await vi.waitFor(() => expect(mount.querySelector('[aria-busy="false"]')).toBeTruthy());
  }
  return calls;
}

it("previews only selected documents and dispatches only the confirmed digest", async () => {
  const calls = await setup((action) => {
    if (action === "home") return home;
    if (action === "plan") return plan;
    return { issueId: "ZM-123", step: "D00", caseId: "case-1" };
  }, { admin: true });
  const scope = { companyId: "company", view: "admin", url: "/api/assistant" };
  expect(calls).toEqual([{ ...scope, action: "home" }]);
  expect(button("生成计划")!.disabled).toBe(true);
  type("测试登录提示");
  click("生成计划");
  await until("确认派单");
  expect(calls[1]).toEqual({ ...scope, action: "plan", projectId: "demo", sourceIds: [], text: "测试登录提示" });
  expect(mount.querySelector(".assistant-share")?.textContent).toContain("示例验收");
  expect(mount.querySelector(".assistant-share")?.textContent).not.toContain("本人私有示例");
  expect(mount.querySelector(".assistant-skill-preview")).toBeNull();
  expect(button("确认派单")!.disabled).toBe(true);
  flushSync(() => mount.querySelector<HTMLInputElement>("details input")!.click());
  expect(button("确认派单")).toBeUndefined();
  click("生成计划");
  await until("确认派单");
  expect(calls[2]?.sourceIds).toEqual(["brief"]);
  type("重新检查登录提示");
  expect(button("确认派单")).toBeUndefined();
  click("生成计划");
  await until("确认派单");
  const check = mount.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1];
  flushSync(() => check.click());
  click("确认派单");
  await until("安排新任务");
  expect(calls[4]).toEqual({ ...scope, action: "dispatch", digest: plan.digest, confirmed: true });
  expect(mount.textContent).toContain("ZM-123");
  expect(mount.textContent).not.toContain("本人私有示例");
});

it.each([false, true])("manages personal memories without granting project access (web=%s)", async (web) => {
  let stored = false;
  const calls = await setup((action) => {
    if (action === "remember") stored = true;
    if (action === "forget") stored = false;
    return { enabled: true, projects: [], memories: stored ? [{ id: "m", text: "示例偏好" }] : [] };
  }, { web });
  expect(button("生成计划")).toBeUndefined();
  type("示例偏好");
  click("确认记住");
  await until("忘记");
  const scope = { companyId: "company", view: "client", url: web ? "/nuphos-api/assistant" : "/api/assistant" };
  expect(calls[1]).toEqual({ ...scope, action: "remember", text: "示例偏好", eventId: expect.stringMatching(/^[\da-f-]{36}$/i) });
  click("忘记");
  expect(calls).toHaveLength(3);
  click("确认删除");
  await vi.waitFor(() => expect(mount.textContent).toContain("还没有已确认的记忆"));
  expect(calls[3]).toEqual({ ...scope, action: "forget", id: "m" });
  expect(calls[4]).toEqual({ ...scope, action: "home" });
  expect(mount.textContent).not.toContain("示例偏好");
});

it("blocks assignment on preview-only accounts and clears the draft on project change", async () => {
  const projects = [project, { ...project, id: "other", name: "Other", documents: [] }];
  const calls = await setup((action) => action === "home" ? { ...home, projects, canDispatch: false } : plan);
  const select = mount.querySelector("select")!;
  const choose = (id: string) => {
    select.value = id;
    flushSync(() => select.dispatchEvent(new Event("change", { bubbles: true })));
  };
  choose(project.id);
  type("测试项目隔离");
  click("生成计划");
  await vi.waitFor(() => expect(mount.querySelector(".assistant-share")).toBeTruthy());
  expect(button("确认派单")).toBeUndefined();
  choose("other");
  expect(mount.textContent).not.toContain("本人私有示例");
  expect(mount.querySelector("textarea")?.value).toBe("");
  expect(calls).toHaveLength(2);
});

it("keeps tasks available without loading private data or advertising a disabled assistant", async () => {
  const calls = await setup(() => home, { disabled: true });
  expect(button("星鳐")).toBeUndefined();
  expect(calls).toEqual([]);
  click("我的任务");
  expect(mount.textContent).toContain("暂无任务");
});

it("does not advertise a production assistant in rehearsal mode", async () => {
  await setup(() => home, { practice: true });
  expect(button("星鳐")).toBeUndefined();
});

const space = { id: "personal", personal: true, name: "个人空间", documents: [] };
const personal = {
  ...home, profile: { name: "星鳐", style: "standard" }, tasks: [], memberName: "演示成员",
  projects: [space, project], accountKey: "session-1",
};
const session = { person: "person", accountKey: personal.accountKey };
function select(index: number, value: string) {
  const input = mount.querySelectorAll("select")[index];
  input.value = value;
  flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
}

it.each([true, false])("keeps private plans and versioned tasks scoped to the login (web=%s)", async (web) => {
  const task = {
    id: "t", revision: 1, title: "本周调研", status: "todo", scenario: "research",
    objective: "查看反馈", acceptance: "列出来源", steps: plan.steps,
  };
  let tasks: typeof task[] = [];
  const calls = await setup((action, data) => {
    if (action === "home") return { ...personal, tasks };
    if (action === "plan") return { ...plan, scenario: "research", canSave: true };
    if (action === "saveTask") tasks = [task];
    if (action === "setTask") tasks = [{ ...tasks[0], status: String(data.status), revision: tasks[0].revision + 1 }];
    if (action === "removeTask") tasks = [];
    return { task: tasks[0] };
  }, { identity: session, web });
  expect(mount.textContent).toContain("演示成员 · 个人空间");
  expect(mount.querySelector("select")!.value).toBe(space.id);
  type("调研本周用户反馈");
  click("生成计划");
  await until("保存到我的待办");
  expect(button("确认派单")).toBeUndefined();
  expect(mount.textContent).toContain("资料调研 · 建议步骤");
  select(1, "research");
  expect(button("保存到我的待办")).toBeUndefined();
  click("生成计划");
  await until("保存到我的待办");
  click("保存到我的待办");
  await until("标记完成");
  expect(mount.textContent).toContain("本周调研");
  click("标记完成");
  await until("重新打开");
  click("重新打开");
  await until("标记完成");
  click("删除");
  expect(calls.find((c) => c.action === "removeTask")).toBeUndefined();
  click("确认删除");
  await vi.waitFor(() => expect(mount.textContent).toContain("暂无个人待办"));
  const scope = {
    url: web ? "/nuphos-api/assistant" : "/api/assistant", view: "client",
    companyId: "company", accountKey: personal.accountKey,
  };
  for (const item of calls) expect(item).toMatchObject(scope);
  expect(calls.filter((item) => item.action !== "home")).toEqual([
    { ...scope, action: "plan", projectId: space.id, text: "调研本周用户反馈", scenario: "auto", sourceIds: [] },
    { ...scope, action: "plan", projectId: space.id, text: "调研本周用户反馈", scenario: "research", sourceIds: [] },
    { ...scope, action: "saveTask", digest: plan.digest },
    { ...scope, action: "setTask", id: "t", status: "done", revision: 1 },
    { ...scope, action: "setTask", id: "t", status: "todo", revision: 2 },
    { ...scope, action: "removeTask", id: "t", revision: 3 },
  ]);
});

it("requires an authorized development project before offering assignment", async () => {
  await setup((action) => action === "home" ? personal :
    { ...plan, canSave: true, scenario: "development" }, { identity: session, admin: true });
  type("修复下载失败界面");
  click("生成计划");
  await until("保存到我的待办");
  expect(button("确认派单")).toBeUndefined();
  select(0, project.id);
  expect(mount.querySelector("textarea")!.value).toBe("");
  type("修复下载失败界面");
  click("生成计划");
  await until("确认派单");
  expect(button("确认派单")!.disabled).toBe(true);
  select(1, "operations");
  expect(button("确认派单")).toBeUndefined();
});

it("persists the member's assistant preferences and never uses a client-selected owner", async () => {
  let profile = personal.profile;
  const calls = await setup((action, data) => {
    if (action === "profile") profile = { name: String(data.name), style: String(data.style) };
    return { ...personal, profile };
  }, { identity: session });
  click("总助设置");
  expect(button("保存设置")!.disabled).toBe(true);
  const input = mount.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "小智");
  flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  select(0, "concise");
  click("保存设置");
  await vi.waitFor(() => expect(mount.querySelector(".zhimai-assistant h2")?.textContent).toBe("小智"));
  expect(calls[1]).toEqual({
    url: "/api/assistant", view: "client", companyId: "company", accountKey: personal.accountKey,
    action: "profile", name: "小智", style: "concise",
  });
});

it("clears private drafts on a same-user session change, including late responses", async () => {
  const identity = { ...session };
  let resolve!: (value: unknown) => void;
  const delayed = new Promise((r) => { resolve = r; });
  const calls = await setup((action) => action === "plan" ? delayed :
    { ...personal, accountKey: identity.accountKey }, { identity });
  type("这是旧账号的私有需求");
  click("生成计划");
  identity.accountKey = "session-2";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(calls.at(-1)).toMatchObject({ action: "home", accountKey: identity.accountKey }));
  resolve({ ...plan, scenario: "development", canSave: true });
  await vi.waitFor(() => expect(mount.querySelector("textarea")!.value).toBe(""));
  expect(mount.textContent).not.toContain("本人私有示例");
  expect(button("保存到我的待办")).toBeUndefined();
  identity.person = "someone-else";
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(button("星鳐")).toBeUndefined());
  expect(mount.querySelector(".zhimai-assistant")).toBeNull();
});

it.each(["denied", "changed"])("clears private content after an invalid home refresh (%s)", async (reason) => {
  let invalid = false;
  await setup(() => !invalid ? personal : reason === "denied" ?
    new Response(null, { status: 403 }) :
    { ...personal, accountKey: "other-session" }, { identity: session });
  type("会话切换前的私密资料");
  invalid = true;
  click("刷新");
  await vi.waitFor(() => expect(button("星鳐")).toBeUndefined());
  expect(mount.querySelector("textarea")).toBeNull();
});

it("never carries memory or an unsaved preference across a hidden page and a new login", async () => {
  const identity = { ...session };
  const calls = await setup(() => identity.accountKey === session.accountKey ? {
    ...personal, memories: [{ id: "old", text: "旧会话记忆" }],
  } : {
    ...personal, accountKey: identity.accountKey, memories: [{ id: "new", text: "新会话记忆" }],
  }, { identity });
  click("我的记忆");
  type("不要在切换账号时保存");
  expect(mount.textContent).toContain("旧会话记忆");
  const visibility = vi.spyOn(document, "visibilityState", "get");
  try {
    visibility.mockReturnValue("hidden");
    flushSync(() => document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(() => expect(mount.querySelector(".zhimai-assistant")).toBeNull());
    identity.accountKey = "session-2";
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await until("我的记忆");
    click("我的记忆");
    expect(mount.querySelector("textarea")!.value).toBe("");
    expect(mount.textContent).toContain("新会话记忆");
    expect(mount.textContent).not.toContain("旧会话记忆");
    type("每周先看客户反馈");
    click("确认记住");
    await vi.waitFor(() => expect(calls.find((item) => item.action === "remember")).toMatchObject({
      accountKey: "session-2", text: "每周先看客户反馈",
    }));
    expect(JSON.stringify(calls)).not.toContain("不要在切换账号时保存");
  } finally {
    visibility.mockRestore();
  }
});

it("deep-links into Xingyao only after the current account has been verified", async () => {
  const calls = await setup(() => home, {admin: true, direct: true});
  expect(calls.map(c => c.action)).toEqual(["home"]);
  expect(mount.querySelector("textarea")).toBeTruthy();
});
it("deep-link stays usable without the assistant and explains unavailable access", async () => {
  const calls = await setup(() => home, {admin: true, direct: true, disabled: true});
  await vi.waitFor(() => expect(mount.textContent).toContain("星鳐当前不可用"));
  expect(calls).toEqual([]);
  expect(mount.querySelector("textarea")).toBeNull();
});

it("shows predicted skills separately from private references and the shared summary", async () => {
  const skillPreview = [{
    step: "D03", role: "测试工程师",
    skills: [
      { name: "mc-playwright", family: "Multica", title: "在浏览器中复现问题", reason: "涉及界面操作" },
      { name: "gstack-qa-only", family: "gstack", reason: "独立复测改动" },
    ],
  }];
  const calls = await setup((action) => action === "home" ? { ...personal, conversation: true } :
    { reply: "计划就绪", tools: ["xingyao_plan"], plan: { ...plan, skillPreview } },
    { admin: true, identity: session });
  await until("发送");
  select(0, project.id);
  type("检查下载中心失败提示");
  click("发送");
  await until("确认派单");
  const details = mount.querySelector<HTMLDetailsElement>(".xingyao-preview .assistant-skill-preview")!;
  expect(details.open).toBe(false);
  details.querySelector("summary")!.click();
  expect(details.open).toBe(true);
  for (const text of ["按需选择", "尚未执行", "D03", "测试工程师", "在浏览器中复现问题", "涉及界面操作", "独立复测改动"])
    expect(details.textContent).toContain(text);
  expect(Array.from(details.querySelectorAll("li code"), (el) => el.textContent))
    .toEqual(["mc-playwright", "gstack-qa-only"]);
  expect(details.textContent).not.toMatch(/Multica|gstack ·/);
  expect(details.textContent).not.toContain("本人私有示例");
  expect(mount.querySelector(".assistant-share")?.textContent).not.toContain("gstack-qa-only");
  expect(button("确认派单")!.disabled).toBe(true);
  expect(calls.map((item) => item.action)).toEqual(["home", "chat"]);
});

it("opens Xingyao in conversation, continues the current preview and asks for approval before dispatch",async()=>{
  let turns=0;
  const calls=await setup((action)=>{
    if(action==="home")return {...personal,conversation:true};
    if(action==="chat")return {reply:"计划就绪",tools:["xingyao_plan"],plan:{...plan,scenario:"development",canSave:true,digest:"digest-"+(++turns)}};
    if(action==="dispatch")return {issueId:"ZM-TEST"};
    throw Error(action);
  },{admin:true,identity:session});
  await until("发送");
  expect(mount.querySelector('textarea')?.getAttribute("aria-label")).toBe("给星鳐发消息");
  select(0, project.id);
  type("修改下载中心失败提示");
  click("发送");
  await until("确认派单");
  expect(button("确认派单")?.disabled).toBe(true);
  const confirm=()=>mount.querySelector<HTMLInputElement>('.xingyao-preview input[type="checkbox"]')!;
  flushSync(()=>confirm().click());
  type("补充：检查深色主题");
  expect(button("确认派单")).toBeUndefined();
  click("发送");
  await until("确认派单");
  expect(calls[2]).toMatchObject({action:"chat",previousDigest:"digest-1",accountKey:session.accountKey});
  expect(button("确认派单")?.disabled).toBe(true);
  flushSync(()=>confirm().click());
  click("确认派单");
  await vi.waitFor(()=>expect(mount.textContent).toContain("ZM-TEST"));
  expect(calls[3]).toMatchObject({action:"dispatch",confirmed:true,digest:"digest-2"});
  expect(mount.textContent).toContain("MCP");
  click("新对话");
  expect(mount.textContent).not.toContain("ZM-TEST");
});
it("keeps model-only mode separate from selected documents and resets it after one request",async()=>{
  const calls=await setup((action)=>action==="home"?{...personal,conversation:true,canAskModel:true}:
    {reply:"添加待办：这是一条模型回答",tools:[],answered:true},{admin:true,identity:session});
  await until("发送");
  select(0,project.id);
  const check=mount.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  flushSync(()=>check[0].click());
  flushSync(()=>check[1].click());
  type("帮我解释转化率");
  click("发送");
  await vi.waitFor(()=>expect(mount.textContent).toContain("这是一条模型回答"));
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({askModel:true,sourceIds:[],previousDigest:null});
  expect(Array.from(mount.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).at(-1)?.checked).toBe(false);
});
