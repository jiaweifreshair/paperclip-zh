import assert from "node:assert/strict";
import test from "node:test";
import { executeTeam } from "./runner.mjs";
import { processAdapter } from "../../adapters/process/index.ts";

const env = {
  ZM_RUNNER: "statistics",
  ZM_MODEL_CATALOG: JSON.stringify([
    {
      id: "store",
      model: "qwen-local",
      url: "http://127.0.0.1:9991/run",
      keyEnv: "STORE_KEY",
      provider: "local",
      inputCentsPerMillion: 0,
      outputCentsPerMillion: 0,
    },
    { id: "report", model: "report-v1", url: "https://model.example.test/run", provider: "report" },
  ]),
  STORE_KEY: "private-value",
};
const sales = { runner: "statistics", tool: "comparison", precision: 2 };
const leader = {
  runner: "model",
  model: "store",
  tool: "summary",
  instructions: "先说变化量",
  knowledge: "件数不含退款",
  temperature: 0.1,
  maxTokens: 240,
  timeoutSec: 15,
};
function team() {
  return {
    goal: "上期 80 件，本期 100 件",
    notes: [],
    leadRole: "ops",
    members: [
      {
        role: "ops",
        name: "总助",
        agent: "1",
        execution: leader,
        title: "运营",
        capabilities: "分析",
      },
      { role: "product", name: "商品", agent: "2", execution: sales },
      {
        role: "finance",
        name: "财务",
        agent: "3",
        execution: { runner: "statistics", tool: "audit", precision: 1 },
      },
    ],
  };
}
const response = () =>
  Response.json({
    choices: [{ message: { content: "本期 100 件，增长25%。" } }],
    usage: { prompt_tokens: 99, completion_tokens: 12 },
  });
test("native process schema describes real process settings", async () => {
  const { fields } = await processAdapter.getConfigSchema();
  for (const key of ["command", "args", "cwd"]) assert(fields.some((f) => f.key === key));
});
test("each member uses its own settings, only completed reports reach the lead, no private config in receipts", async () => {
  const calls = [];
  const results = await executeTeam(team(), {
    env,
    request: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return response();
    },
  });
  assert.equal(calls.length, 1);
  assert.match(results[0].text, /增长25.00%/);
  assert.match(results[1].text, /变化 20 件/);
  const { url, body } = calls[0];
  assert.equal(url, "http://127.0.0.1:9991/run");
  assert.equal(body.model, "qwen-local");
  assert.equal(body.max_tokens, 240);
  assert.equal(body.temperature, 0.1);
  for (const term of ["先说变化量", "件数不含退款", "增长25.00%", "变化 20 件", "分析"])
    assert(JSON.stringify(body.messages).includes(term));
  assert.equal(results[2].receipt.outputTokens, 12);
  assert.equal(new Set(results.map((x) => x.receipt.version)).size, 3);
  assert.doesNotMatch(JSON.stringify(results), /private-value|件数不含退款|先说变化量|9991/);
});
test("two providers keep distinct settings and credentials", async () => {
  const task = team();
  task.members[1].execution = { runner: "model", tool: "none", model: "report" };
  const models = [];
  await executeTeam(task, {
    env,
    request: async (url, init) => {
      const { model } = JSON.parse(init.body);
      models.push(model);
      assert.equal(Boolean(init.headers.Authorization), model === "qwen-local");
      return response();
    },
  });
  assert.deepEqual(models, ["report-v1", "qwen-local"]);
});
test("invalid profile, unknown model and over-budget member stop before execution", async () => {
  for (const change of [
    { execution: { ...leader, model: "other" } },
    { execution: { ...leader, url: "https://invalid" } },
    { execution: { ...leader, temperature: 9 } },
    { budget: 1, spent: 1 },
  ]) {
    const task = team();
    Object.assign(task.members[0], change);
    let calls = 0;
    await assert.rejects(
      executeTeam(task, {
        env,
        request: async () => {
          calls++;
          return response();
        },
      }),
    );
    assert.equal(calls, 0);
  }
});
test("old tasks inherit the deployment default and a changed precision has a different version", async () => {
  const t = team();
  for (const m of t.members) delete m.execution;
  const first = await executeTeam(t, { env });
  assert.match(first.at(-1).text, /商品与财务口径一致/);
  t.members[1].execution = sales;
  const next = await executeTeam(t, { env });
  assert.notEqual(next[0].receipt.version, first[0].receipt.version);
  assert.equal(next[2].receipt.version, first[2].receipt.version);
});
test("model errors do not produce fallback deliveries", async () => {
  for (const result of [new Response(null, { status: 503 }), Response.json({ choices: [] })])
    await assert.rejects(executeTeam(team(), { env, request: async () => result }));
});

test("the English sales example works for an individual agent and a team", async () => {
  const task = team();
  task.members[0].execution = { runner: "statistics", tool: "summary" };
  task.goal = "Compare sales. Previous 320 units, current 400 units.";
  task.notes = ["Please show the formula."];
  const result = await executeTeam(task, { env });
  assert.match(result[0].text, /up 25.00%/);
  assert.match(result[1].text, /80 units/);
  assert.match(result[2].text, /Calculation/);
  assert.doesNotMatch(result.map((r) => r.text).join(""), /[一-龥]/);
  const solo = await executeTeam(
    { ...task, members: [task.members[1]], leadRole: "product" },
    { env },
  );
  assert.equal(solo.length, 1);
  assert.equal(solo[0].lead, true);
});

test("incomplete generations are accounted for and never reach a reviewer", async () => {
  const task = team();
  task.members = task.members.slice(0, 1);
  for (const finish_reason of ["length", "content_filter", undefined, "stop"]) {
    const usage = [];
    const result = executeTeam(task, {
      env,
      recordUsage: async (_id, _run, value) => usage.push(value),
      request: async () =>
        Response.json({
          choices: [{ finish_reason, message: { content: "文案" } }],
          usage: { prompt_tokens: 44, completion_tokens: leader.maxTokens },
        }),
    });
    if (finish_reason === "stop") assert.equal((await result).length, 1);
    else await assert.rejects(result, /未提交/);
    assert.equal(usage.length, 1);
    assert.equal(usage[0].outputTokens, leader.maxTokens);
  }
});

test("first delivery includes an auditable formula and isolates a single sales channel", async () => {
  const task = team();
  task.goal = "商品卡销量，上期 80 件，本期 76 件，请复算变化率并提一条建议。";
  let messages;
  const results = await executeTeam(task, { env, request: async (_, init) => {
    messages = JSON.parse(init.body).messages;
    return response();
  }});
  assert.match(results.at(-1).text, /\(76 − 80\) ÷ 80 × 100% = -5\.0%/);
  assert.match(results.at(-1).text, /商品卡核验项.*点击率、支付转化率、退款件数/);
  assert.doesNotMatch(results.at(-1).text, /直播间/);
  assert.doesNotMatch(messages[0].content, /76 件/);
  assert.equal(JSON.parse(messages[1].content.split("\n")[0]).goal, task.goal);
});

test("solo briefs ground the product in user data without treating examples as task instructions", async () => {
  const task = team();
  task.members = [task.members[0]];
  task.members[0].execution = { ...leader, tool: "none" };
  task.goal = "请为旅行水壶写一句短视频开场白和一条具体拍摄动作。";
  await executeTeam(task, { env, request: async (_, init) => {
    const [system, input] = JSON.parse(init.body).messages;
    assert.doesNotMatch(system.content, /旅行水壶|汇总成员/);
    assert.equal(JSON.parse(input.content.split("\n")[0]).subject, "旅行水壶");
    return response();
  }});
});

test("a sales brief does not recast comparison tasks or infer an unrelated channel", async () => {
  for (const [goal, checklist] of [
    ["复算直播间销量并提一条建议", "直播间核验项"],
    ["对比商品卡与直播间并提一条建议", null],
    ["只列出商品卡销量变化", null],
    ["复算销量并提一条建议", null],
  ]) {
    const task = team();
    task.goal = goal + "，上期 80 件，本期 80 件";
    task.members[0].execution = { runner: "statistics", tool: "summary" };
    const result = (await executeTeam(task, { env })).at(-1).text;
    assert.match(result, /持平/);
    assert.match(result, /\(80 − 80\) ÷ 80 × 100% = 0\.0%/);
    if (checklist) assert(result.includes(checklist));
    else assert.doesNotMatch(result, /核验项/);
  }
});

test("the current creative revision follows the brief and supersedes earlier corrections", async () => {
  const task = team();
  task.members = [task.members[0]];
  task.members[0].execution = { ...leader, tool: "none" };
  task.goal = "请为玻璃罐写一句短视频开场白和一条拍摄动作。";
  task.notes = ["只要俯拍", "这次改为平视，保留开场。"];
  const calls = [];
  await executeTeam(task, { env, request: async (_, init) => {
    calls.push(JSON.parse(init.body).messages);
    return response();
  } });
  const [system, user] = calls[0];
  assert(!system.content.includes(task.notes[1]));
  assert(user.content.includes(task.notes[0]));
  assert(user.content.endsWith(task.notes[1]));
});

test("97API keeps job instructions separate from user data", async () => {
  const gateway = { id: "text", provider: "97api", model: "gpt-6.3-astra", url: "https://www.97api.com/v1/chat/completions" };
  const execution = {runner:"model", model:gateway.id, tool:"none", instructions:"请只给算式"};
  const [r] = await executeTeam({
    goal:"120 个积分换 6 份礼物", notes:[], leadRole:"general",
    members:[{role:"general",name:"通用",agent:"example",execution}],
  }, {
    env: { ZM_MODEL_CATALOG: JSON.stringify([gateway]) },
    request: async (_, options) => {
      const {messages} = JSON.parse(options.body);
      assert.deepEqual(messages.map(m=>m.role), ["developer","user"]);
      assert.match(messages[0].content, /请只给算式/);
      assert.match(messages[1].content, /120/);
      return Response.json({model:gateway.model,choices:[{finish_reason:"stop",message:{content:"120 ÷ 6 = 20"}}]});
    },
  });
  assert.equal(r.text, "120 ÷ 6 = 20");
});
