import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { UserError } from "../services/collaboration/errors.mjs";
import { callAssistantTool } from "./assistant-mcp.mjs";

const projectId = randomUUID(),
  digest = "b".repeat(64);
const plan = {
  text: "整理上线前测试清单",
  sourceIds: [randomUUID()],
  projectId,
  scenario: "development",
};

test("seven assistant tools negotiate MCP and return the structured wire result exactly once", async () => {
  for (const [action, name, args] of [
    ["listTasks", "xingyao_list_tasks", {}],
    ["recall", "xingyao_recall", { text: "上线" }],
    [
      "remember",
      "xingyao_remember",
      { text: "上线前复核", eventId: randomUUID() },
    ],
    ["plan", "xingyao_plan", plan],
    ["saveTask", "xingyao_save_task", { digest }],
    [
      "setTask",
      "xingyao_set_task",
      { id: randomUUID(), status: "done", revision: 1 },
    ],
    ["dispatch", "xingyao_dispatch", { digest, confirmed: true }],
  ]) {
    const calls = [];
    const receipt = {
      id: randomUUID(),
      title: "跨端\n待办",
      createdAt: new Date(0),
    };
    const response = await callAssistantTool(action, args, async (input) => {
      calls.push(input);
      return receipt;
    });
    assert.deepEqual(calls, [{ action, ...args }]);
    assert.deepEqual(response, {
      tool: name,
      result: JSON.parse(JSON.stringify(receipt)),
    });
  }
});

test("invalid operations, extra identity fields and unconfirmed calls never reach the host", async () => {
  let calls = 0;
  const execute = async () => {
    calls++;
    return {};
  };
  const extraIds = [randomUUID()];
  extraIds.owner = "member";
  for (const [action, args] of [
    ["toString", {}],
    ["__proto__", {}],
    ["xingyao_dispatch", {}],
    ["removeTask", {}],
    ["listTasks", null],
    ["listTasks", []],
    ["listTasks", { accountKey: "other" }],
    ["listTasks", Object.create({ memberId: "another" })],
    ["recall", { text: "" }],
    ["recall", { text: "a".repeat(181) }],
    ["remember", { text: "我的偏好", eventId: "other" }],
    ["remember", { text: "密钥：123456", eventId: randomUUID() }],
    ["plan", { ...plan, action: "dispatch" }],
    ["plan", { ...plan, companyId: projectId }],
    ["plan", { ...plan, userId: "other" }],
    ["plan", { ...plan, scenario: "release" }],
    ["plan", { ...plan, sourceIds: [projectId, projectId] }],
    ["plan", { ...plan, sourceIds: extraIds }],
    ["plan", { ...plan, sourceIds: Array(1) }],
    [
      "plan",
      { ...plan, sourceIds: Array.from({ length: 9 }, () => randomUUID()) },
    ],
    ["plan", { ...plan, projectId: "other" }],
    ["plan", { ...plan, text: "太短" }],
    ["dispatch", { digest }],
    ["dispatch", { digest, confirmed: false }],
    ["dispatch", { digest, confirmed: true, token: "hidden" }],
    ["saveTask", { digest: digest.toUpperCase() }],
    ["setTask", { id: projectId, revision: 0, status: "todo" }],
    ["setTask", { id: projectId, revision: 1, status: "approved" }],
  ])
    await assert.rejects(callAssistantTool(action, args, execute), {
      status: 422,
    });
  assert.equal(calls, 0);
});

test("the caller gets the original business error but never internal failures or retries", async () => {
  const original = new UserError(409, "待办已更新，请刷新。");
  let writes = 0;
  for (const [execute, expected] of [
    [
      () => {
        throw original;
      },
      409,
    ],
    [
      () => {
        throw Object.assign(new Error("private details"), { status: 403 });
      },
      502,
    ],
    [() => ({ error: "private", extra: "private" }), 502],
    [() => ({ id: 1n }), 502],
    [() => null, 502],
  ]) {
    await assert.rejects(
      callAssistantTool("dispatch", { digest, confirmed: true }, async () => {
        writes++;
        return execute();
      }),
      (error) => {
        assert.ok(error instanceof UserError);
        assert.equal(error.status, expected);
        if (expected === 409) assert.equal(error.message, original.message);
        else assert.doesNotMatch(error.message, /private|BigInt|JSON/i);
        return true;
      },
    );
  }
  assert.equal(writes, 5);
});

test("concurrent same-action calls keep arguments, replies and host contexts separate", async () => {
  const args = structuredClone(plan);
  const calls = ["a", "b"].map((owner) =>
    callAssistantTool("plan", args, async (input) => ({
      owner,
      sourceIds: input.sourceIds,
      description: owner.repeat(80000),
    })),
  );
  args.sourceIds.length = 0;
  const responses = await Promise.all(calls);
  for (const [i, owner] of ["a", "b"].entries()) {
    assert.equal(responses[i].result.owner, owner);
    assert.equal(responses[i].result.description, owner.repeat(80000));
    assert.deepEqual(responses[i].result.sourceIds, plan.sourceIds);
  }
});
