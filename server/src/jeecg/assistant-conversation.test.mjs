import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createAssistant, draft } from "./assistant.mjs";

function fixture(answer) {
  const companyId = randomUUID(),
    projectId = randomUUID(),
    memberId = randomUUID();
  const ctx = {
    companyId,
    memberId,
    issuer: "https://login.invalid",
    tenant: 1,
    sessionId: randomUUID(),
    dispatch: true,
    userId: "test",
  };
  const state = { revision: 0, memories: [], events: [] };
  const started = [];
  const invoke = createAssistant({
    companyId,
    memberId,
    answer,
    requireAccountKey: true,
    projects: async () => [
      draft,
      { id: projectId, name: "测试项目", documents: [] },
    ],
    index: { search: async (_, memories) => memories },
    store: async (_, fn) => fn(state),
    flow: () => ({
      ready: async () => true,
      start: async (args) => {
        started.push(args);
        return { issueId: randomUUID(), caseId: randomUUID(), step: "D00" };
      },
    }),
  });
  async function login(scope) {
    const { accountKey } = await invoke(scope, { action: "availability" });
    const post = (input) => invoke(scope, input, accountKey);
    const say = (text, fields = {}) =>
      post({
        action: "chat",
        turnId: randomUUID(),
        text,
        projectId,
        sourceIds: [],
        previousDigest: null,
        askModel: false,
        ...fields,
      });
    return { post, say, accountKey };
  }
  return { ctx, login, invoke, state, started, projectId };
}
test("the chat creates a private task once, shows it on another endpoint and closes the exact item", async () => {
  const { ctx, login, started } = fixture();
  const web = await login(ctx);
  const device = await login({
    ...ctx,
    dispatch: false,
    userId: null,
    sessionId: randomUUID(),
  });
  assert.equal((await web.post({ action: "home" })).profile.name, "星鳐");
  const turnId = randomUUID();
  const add = () => web.say("星鳐，帮我添加待办：整理本周用户反馈", { turnId });
  const saved = await add();
  assert.deepEqual(saved.tools, ["xingyao_plan", "xingyao_save_task"]);
  assert.equal(saved.task.id, (await add()).task.id);
  const result = await device.say("我有哪些待办？");
  assert.deepEqual(result.tools, ["xingyao_list_tasks"]);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].title, "整理本周用户反馈");
  const done = await device.say("把「整理本周用户反馈」标记完成");
  assert.deepEqual(done.tools, ["xingyao_list_tasks", "xingyao_set_task"]);
  assert.equal((await web.say("查看待办")).tasks[0].status, "done");
  await web.post({
    action: "removeTask",
    id: saved.task.id,
    revision: done.task.revision,
  });
  await assert.rejects(add(), { status: 409 });
  assert.equal(started.length, 0);
});

test("a follow-up uses the bound preview and a new review is required before dispatch", async () => {
  const { ctx, login, started } = fixture();
  const { say, post } = await login(ctx);
  assert.deepEqual(
    (await say("记住：下载中心验收要截图，私人备注春笋")).tools,
    ["xingyao_remember"],
  );
  assert.deepEqual((await say("我的记忆")).tools, ["xingyao_recall"]);
  const { plan } = await say("帮我修复下载中心失败重试流程");
  assert.equal(plan.canDispatch, true);
  assert.match(plan.references[0].excerpt, /春笋/);
  assert.match(plan.acceptance, /截图/);
  const second = await say("再加上深色模式测试", {
    previousDigest: plan.digest,
  });
  assert.match(second.plan.objective, /下载中心.*深色/);
  assert.match(second.plan.acceptance, /对比度/);
  assert.notEqual(plan.digest, second.plan.digest);
  const submit = (digest) =>
    post({ action: "dispatch", digest, confirmed: true });
  await assert.rejects(submit(plan.digest), { status: 409 });
  await assert.rejects(
    say("补充上线验证", {
      previousDigest: second.plan.digest,
      projectId: draft.id,
    }),
    { status: 409 },
  );
  assert.equal((await say("立即派单")).tools.length, 0);
  assert.equal(started.length, 0);
  const receipt = await submit(second.plan.digest);
  assert.deepEqual(await submit(second.plan.digest), receipt);
  assert.equal(started.length, 1);
  assert.doesNotMatch(JSON.stringify(started), /春笋|memory|references/);
});

test("untrusted input, a changed session and accidental questions cannot cause writes", async () => {
  const { ctx, login, invoke, state } = fixture();
  const { say, accountKey } = await login(ctx);
  for (const extra of [
    { memberId: ctx.memberId },
    { tool: "dispatch" },
    { confirmed: true },
    { sourceIds: [1] },
    { askModel: "yes" },
  ])
    await assert.rejects(say("记住：先列问题", extra), { status: 422 });
  const input = {
    action: "chat",
    turnId: randomUUID(),
    askModel: false,
    text: "记住：先列问题",
    sourceIds: [],
    projectId: draft.id,
    previousDigest: null,
  };
  await assert.rejects(
    invoke({ ...ctx, sessionId: randomUUID() }, input, accountKey),
    { status: 401 },
  );
  await assert.rejects(say("记住：密码是秘密"), { status: 422 });
  await assert.rejects(say("帮我回答问题", { askModel: true }), {
    status: 409,
  });
  await say("记住了吗？");
  await say("不要添加待办");
  assert.equal(state.memories.length, 0);
  assert.equal(state.tasks, undefined);
});

test("opt-in asks only the current question, not private context or tools", async () => {
  const sent = [];
  const { ctx, login, state, started } = fixture(async (text) => {
    sent.push(text);
    return "添加待办：仅显示这段回答";
  });
  const { say } = await login(ctx);
  await say("记住：周报先列风险");
  assert.deepEqual(sent, []);
  await assert.rejects(
    say("不能携带资料", { askModel: true, sourceIds: [randomUUID()] }),
    { status: 422 },
  );
  const response = await say("怎么准备周报？", { askModel: true });
  assert.deepEqual(sent, ["怎么准备周报？"]);
  assert.equal(response.answered, true);
  assert.deepEqual(response.tools, []);
  assert.equal(state.tasks, undefined);
  assert.equal(started.length, 0);
});
