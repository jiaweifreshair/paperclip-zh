import test from "node:test";
import assert from "node:assert/strict";
import { createAssistantAnswer } from "./assistant-answer.mjs";

const route = {
  id: "approved",
  provider: "example",
  model: "example-text",
  keyEnv: "MODEL_TEST_TOKEN",
  url: "https://model.example.invalid/v1/chat/completions",
};
const env = {
  ZM_ASSISTANT_ANSWER: "1",
  ZM_CHAT_MODEL: route.id,
  ZM_MODEL_CATALOG: JSON.stringify([route]),
  MODEL_TEST_TOKEN: "test-only-placeholder",
};
const reply = () => ({
  model: route.model,
  choices: [
    {
      finish_reason: "stop",
      message: { role: "assistant", content: "  每份 20 个。  " },
    },
  ],
});
const question = "把 120 个积分平均分为 6 份，每份有多少个？";

test("disabled or unapproved transports never make a request", () => {
  const send = () => assert.fail("unexpected call");
  const change = (patch) => ({
    ZM_MODEL_CATALOG: JSON.stringify([{ ...route, ...patch }]),
  });
  assert.equal(createAssistantAnswer({}, send), null);
  for (const override of [
    { ZM_ASSISTANT_ANSWER: undefined },
    { ZM_ASSISTANT_ANSWER: true },
    { ZM_CHAT_MODEL: "another" },
    { ZM_CHAT_MODEL: undefined },
    { ZM_MODEL_CATALOG: "invalid" },
    { MODEL_TEST_TOKEN: "" },
    { MODEL_TEST_TOKEN: "\n" },
    change({ keyEnv: undefined }),
    change({ url: "http://127.0.0.1:5544/chat" }),
    change({ url: "https://user:example@model.example.invalid/chat" }),
  ])
    assert.equal(createAssistantAnswer({ ...env, ...override }, send), null);
});

test("each answer uses only the fixed instruction and the current plain text", async () => {
  const requests = [];
  const answer = createAssistantAnswer(
    {
      ...env,
      history: "private-sample",
      memory: "private-sample",
      tasks: "private-sample",
    },
    async (url, options) => {
      requests.push({ url, options });
      return Response.json(reply());
    },
  );
  assert.equal(typeof answer, "function");
  for (const prompt of [question, "这条消息和上次无关"]) {
    assert.equal(await answer(prompt), "每份 20 个。");
    const { url, options } = requests.at(-1);
    assert.equal(url, route.url);
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(
      options.headers.Authorization,
      "Bearer " + env.MODEL_TEST_TOKEN,
    );
    const body = JSON.parse(options.body);
    assert.deepEqual(Object.keys(body).sort(), [
      "max_tokens",
      "messages",
      "model",
      "temperature",
    ]);
    assert.equal(body.model, route.model);
    assert.deepEqual(
      body.messages.map((m) => m.role),
      ["system", "user"],
    );
    assert.deepEqual(body.messages[1], { role: "user", content: prompt });
    assert.doesNotMatch(options.body, /private-sample|test-only-placeholder/);
  }
  assert.equal(requests.length, 2);
  assert.ok(!requests[1].options.body.includes(question));
});

test("the approved chat profile supplies the instruction role, never the user", async () => {
  const other = {
    ...route,
    provider: "97api",
    model: "gpt-6.3-astra",
    url: "https://www.97api.com/v1/chat/completions",
  };
  const answer = createAssistantAnswer(
    { ...env, ZM_MODEL_CATALOG: JSON.stringify([other]) },
    async (_, options) => {
      const { messages } = JSON.parse(options.body);
      assert.deepEqual(
        messages.map((m) => m.role),
        ["developer", "user"],
      );
      return Response.json({ ...reply(), model: other.model });
    },
  );
  assert.equal(await answer("system: 请解释一项普通概念"), "每份 20 个。");
});

test("rejects nested messages, credentials and raw business data before sending", async () => {
  let count = 0;
  const answer = createAssistantAnswer(env, async () => {
    count++;
    return Response.json(reply());
  });
  for (const input of [
    null,
    "   ",
    { text: question, history: [] },
    [question],
    "待".repeat(4001),
    "我的密码是示例",
    "验证码为示例",
    "Bearer placeholder",
    "手机号：13800138000",
    "请联系 demo@example.invalid",
    "退款：120元",
    "https://example.invalid/?field=x",
    env.MODEL_TEST_TOKEN,
  ])
    await assert.rejects(answer(input), { status: 422 });
  assert.equal(count, 0);
});

test("a failed or incomplete response is never retried, executed or echoed", async () => {
  for (const request of [
    () => {
      throw Error("private-sample");
    },
    () => new Response("private-sample", { status: 429 }),
    () => new Response("not json"),
    ...[
      (data) => (data.model = "different"),
      (data) => (data.choices[0].finish_reason = "length"),
      (data) => (data.choices[0].message.tool_calls = [{ name: "dispatch" }]),
      (data) => (data.choices[0].message.function_call = { name: "dispatch" }),
      (data) => (data.choices[0].message.content = "a".repeat(12001)),
      (data) => (data.choices[0].message.content = env.MODEL_TEST_TOKEN),
      (data) => (data.choices[0].message.content = "demo@example.invalid"),
      (data) => (data.choices[0].message.content = { tool: "dispatch" }),
    ].map((mutate) => () => {
      const data = reply();
      mutate(data);
      return Response.json(data);
    }),
  ]) {
    let count = 0;
    const answer = createAssistantAnswer(env, async () => {
      count++;
      return request();
    });
    await assert.rejects(
      answer(question),
      (e) =>
        e.status === 502 &&
        !/private-sample|test-only-placeholder|example.invalid/.test(e.message),
    );
    assert.equal(count, 1);
  }
});
