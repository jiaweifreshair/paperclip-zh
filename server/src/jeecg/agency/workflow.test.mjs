import test from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createCenter } from "./center.mjs";
import { measure } from "./quality.mjs";
import {
  summary,
  ratio,
} from "../../../../ui/src/features/collaboration/agency/stats.mjs";

const until = async (fn) => {
  for (let n = 0; n < 240; n++) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail("状态未按预期变更");
};
function sample({ mode = "decision", replace = false } = {}) {
  const ledger = new DatabaseSync(":memory:");
  const workspace = randomUUID();
  const staff = [
    "admin",
    "owner",
    "review",
    "decide",
    "partner",
    "visitor",
  ].map((id) => ({ name: id, id }));
  const context = (who) => ({
    people: who === "admin" ? staff : staff.filter((x) => x.id === who),
    me: staff.find((x) => x.id === who),
    admin: who === "admin",
  });
  const policy = {
    mode,
    owners: ["owner"],
    reviewers: mode === "decision" || mode === "review" ? ["review"] : [],
    deciders: mode === "decision" ? ["decide"] : [],
    partners: ["partner"],
  };
  const rule = () => ({ version: 2, policy, rev: 1 });
  const neurons = ["live", "media"].map((role) => ({
    agent: randomUUID(),
    name: role,
    role,
  }));
  const cat = {
    neurons,
    resources: [
      {
        active: true,
        name: "两岗",
        scene: "group",
        memberRoles: ["live", "media"],
        leadRole: "live",
        version: 2,
      },
    ],
  };
  const issues = new Map();
  const pc = async (route, data, method) => {
    if (method === "PATCH") {
      const issue = issues.get(route.split("/")[1]);
      assert.equal(issue.status, "in_review");
      assert.equal(data.status, "done");
      issue.status = data.status;
      return issue;
    }
    if (data) {
      assert.equal(route, "companies/" + workspace + "/issues");
      const id = randomUUID();
      const assigned = {
        ...data,
        id,
        identifier: "CMP-" + (issues.size + 1),
        companyId: workspace,
        createdByUserId: "local-board",
        status: "in_review",
        runId: randomUUID(),
      };
      issues.set(id, assigned);
      return assigned;
    }
    const [type, id, key] = route.split("/");
    if (type === "heartbeat-runs") {
      const x = [...issues.values()].find((i) => i.runId === id);
      return {
        id,
        status: "succeeded",
        companyId: workspace,
        agentId: x.assigneeAgentId,
        issueId: x.id,
        exitCode: 0,
      };
    }
    const issue = issues.get(id);
    if (!key) return issue;
    const props = JSON.parse(issue.description.split("\n")[1]);
    const receipt = {
      ...props,
      runId: issue.runId,
      issueId: id,
      model: "stub",
      response: issue.runId,
      metrics: measure("live", [100, 50, 10]).expected,
      advice: "按时段核对同一直播人群",
    };
    if (replace && issue.identifier === "CMP-2") receipt.store = randomUUID();
    return { updatedByAgentId: props.agent, body: JSON.stringify(receipt) };
  };
  const c = createCenter({ pc, ledger, rule, workspace });
  const send = (user, op, params) =>
    c.perform(op, context(user), { requestId: randomUUID(), ...params }, cat);
  const read = (who = "owner") => c.view(context(who)).tasks[0];
  const store = send("admin", "merchant", {
    items: [
      {
        name: "甲店",
        merchant: "甲商家",
        category: "服饰",
        owner: "owner",
        code: "QA1",
      },
    ],
  }).stores[0];
  const req = {
    store,
    storeRev: 1,
    scene: "group",
    kind: "live",
    values: [100, 50, 10],
    due: new Date(Date.now() + 3600000).toISOString(),
    priority: "medium",
    rev: 1,
    period: "2026-08-10",
  };
  const dispatch = (data = {}) =>
    send("owner", "dispatch", { items: [{ ...req, ...data }] });
  const act = (user, action, params = {}) =>
    send(user, "agency-action", {
      id: read().id,
      rev: read().rev,
      action,
      note: "同一人群核对通过",
      ...params,
    });
  return { act, read, dispatch, issues, policy };
}
test("双神经元依次交付，必须先复核，验收后回填且不能重签", async () => {
  const { read, act, dispatch, issues, policy } = sample();
  assert.throws(() => dispatch({ roles: ["live"] }));
  assert.throws(() => dispatch({ period: "2026-02-29" }));
  dispatch();
  assert.equal(read("visitor"), undefined);
  assert.throws(() => act("owner", "accept"));
  assert.throws(() => act("partner", "review"));
  await until(() => read().phase === "review");
  assert.equal(issues.size, 2);
  assert.equal(read().slots.length, 2);
  assert.throws(() => act("decide", "accept"));
  policy.reviewers = [];
  assert.throws(() => act("review", "review"));
  policy.reviewers = ["review"];
  act("review", "review", { minutes: 3 });
  assert.throws(() => act("review", "accept"));
  act("decide", "accept", { minutes: 2 });
  await until(() => read().phase === "accepted");
  assert.throws(() => act("decide", "accept"));
  const effect = {
    period: "2026-08-11",
    values: [100, 55, 11],
    adopted: "yes",
  };
  assert.throws(() => act("review", "effect", effect));
  assert.throws(() =>
    act("owner", "effect", { ...effect, period: "2026-08-09" }),
  );
  act("owner", "effect", effect);
  assert.deepEqual(read().effect.delta, [500, 0]);
  const result = summary([read()]);
  assert.equal(result.total.mins, 5);
  assert.equal(result.total.feedback, 1);
  assert.equal(result.total.done, 1);
  assert.equal(result.agents.length, 2);
  assert([...issues.values()].every((x) => x.status === "done"));
});
test("同一神经节的第二岗位串店，整单不进入审批", async () => {
  const { read, act, dispatch, issues } = sample({ replace: true });
  dispatch();
  await until(() => read().phase === "blocked");
  assert.equal(issues.size, 2);
  assert(!read().verifiedAt);
  assert.throws(() => act("review", "review"));
  assert.throws(() => act("decide", "accept"));
  assert([...issues.values()].every((x) => x.status === "in_review"));
});
test("自动交付也需要双岗位凭据，不虚增人工验收；店铺同名仍分开", async () => {
  const { read, dispatch } = sample({ mode: "auto" });
  dispatch();
  await until(() => read().phase === "closed");
  const t = read();
  const { total, stores, owners, agents } = summary([
    t,
    { ...t, store: randomUUID(), code: "QA2" },
  ]);
  assert.equal(stores.length, 2);
  assert.equal(owners[0].shops.size, 2);
  assert.equal(
    agents.every((x) => x.done === 2),
    true,
  );
  assert.equal(total.done, 0);
  assert.equal(total.auto, 2);
  assert.equal(ratio(total.first, total.done), "—");
});
