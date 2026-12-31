import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { createService } from "../mcp.mjs";
import { fixture } from "./worker.mjs";

async function exercise(t, health) {
  const f = await fixture(t);
  const { invoke } = createService(f);
  const { scope } = f;
  const call = async (command, args) => {
    const result = await invoke("zhimai_dev_" + command, args);
    assert(!result.error, command + ": " + result.error);
    return result;
  };
  const readiness = await call("status", scope);
  assert.equal(readiness.ready, true);
  assert.equal(readiness.roles.length, 5);
  const testResult = await call("test", { projectId: scope.projectId });
  assert.equal(testResult.verdict, "pass");
  const { candidate } = testResult;
  // Exercise receipt matching only. No artifact is uploaded or deployed.
  const artifact = createHash("sha256")
    .update("simulation:" + candidate)
    .digest("hex");
  const start = {
    action: "start",
    requestId: randomUUID(),
    title: "显示计划验收条件",
    objective: "让审阅人能区分同名任务",
    acceptance: "计划展示目标和有序验收条件",
  };
  let view;
  const changeFor = (action, params) => ({
    action,
    caseId: view.caseId,
    expectedRev: view.rev,
    ...params,
  });
  async function apply(change) {
    const { digest } = await call("preview", { ...scope, change });
    const result = await call("apply", { ...scope, digest, approved: true });
    assert.equal(result.applied, true);
    const fresh = await call("status", { ...scope, caseId: result.caseId });
    assert.equal(fresh.rev, result.rev);
    assert.equal(fresh.step, result.step);
    assert.equal(fresh.accepted, result.accepted);
    return fresh;
  }
  const visited = [];
  async function advance(step, action, params) {
    assert.equal(view.step, step);
    if (view.state === "draft_pending") {
      const reader = f.wakeups.at(-1);
      const current = await f.readAsAgent(view.caseId, view.issueId, reader);
      const methods = current.draftContext.selectedSkills;
      const expected = {
        D00: "customer-research",
        D01: "gstack-spec",
        D02: "gstack-review",
        D03: "gstack-qa-only",
        D04: "gstack-careful",
        RELEASE: "gstack-careful",
        D05: "analytics",
      }[step];
      assert.equal(methods[0].name, expected);
      assert(methods.every((m) => m.instruction && m.reason));
      assert(!JSON.stringify(methods).includes(start.objective));
    }
    const next = await apply(changeFor(action, params));
    assert(next.rev > view.rev);
    assert.equal(next.caseId, view.caseId);
    assert.equal(next.issueId, view.issueId);
    visited.push(step);
    view = next;
  }
  const confirm = (step, decision) =>
    advance(step, "confirm", {
      step,
      decision,
      evidence: "由隔离测试成员模拟决定，未实际发布。",
    });
  const reject = async (action, params) => {
    const blocked = await invoke("zhimai_dev_preview", {
      ...scope,
      change: changeFor(action, params),
    });
    assert(blocked.error);
    const fresh = await call("status", { ...scope, caseId: view.caseId });
    assert.equal(fresh.rev, view.rev);
  };
  view = await apply(start);
  assert.equal((await apply(start)).caseId, view.caseId);
  assert.equal(f.issues.size, 1);
  assert.equal(f.wakeups.length, 1);
  await advance("D00", "draft", {
    step: "D00",
    evidence: "运营反馈同名计划的验收范围不清楚。",
  });
  await advance("D01", "draft", {
    step: "D01",
    evidence: "同名任务分别变更目标与验收条件，验证计划内容。",
  });
  await confirm("G01", "通过");
  const submit = async () => {
    await advance("D02", "develop", {
      candidate,
      evidence: "计划保留有序验收条件并可区分同名任务。",
    });
    assert(!view.test);
    await advance("D03", "test", { candidate });
    assert.equal(view.test.candidate, candidate);
    assert.equal(view.test.verdict, "pass");
    assert.equal(view.test.passed, testResult.passed);
  };
  await submit();
  if (health === "pass") {
    await confirm("G03", "退回");
    assert.equal(view.step, "D02");
    assert.match(view.lastHandoff, /退回/);
    await submit();
  }
  await confirm("G03", "通过");
  await advance("D04", "preflight", {
    candidate,
    artifact,
    environment: "隔离测试",
    rollback: "恢复上个模拟版本",
    evidence: "仅比对模拟制品，不执行实际部署。",
  });
  await confirm("G04", "批准发布");
  await advance("RELEASE", "release", {
    artifact,
    deployed: artifact,
    health,
    receipt: "模拟回执编号甲",
    evidence: "仅测试发布状态传递，无线上变更。",
  });
  if (health === "pass") {
    await confirm("G_RELEASE", "已上线");
    await advance("D05", "verify", {
      artifact,
      evidence: "模拟运营验收，复核计划可读性。",
    });
    await confirm("G05", "通过");
    assert.equal(view.awaitingDelivery, true);
    assert.equal(view.accepted, false);
    await advance(null, "deliver", {
      decision: "accept",
      evidence: "隔离演练签收，未实际部署。",
    });
    assert.equal(view.accepted, true);
    assert.equal(f.issues.get(view.issueId).status, "done");
  } else {
    await reject("confirm", {
      step: "G_RELEASE",
      decision: "已上线",
      evidence: "测试异常不可误报成功。",
    });
    await confirm("G_RELEASE", "异常转人工");
    assert.equal(view.manualTransfer, true);
    assert.equal(view.awaitingDelivery, false);
    assert.equal(view.accepted, false);
    await reject("deliver", {
      decision: "accept",
      evidence: "异常转人工后不能签收。",
    });
  }
  assert.equal(view.step, null);
  const notices = (await f.events()).filter((e) =>
    ["flow.agent_woken", "flow.confirmation_requested"].includes(e.eventType),
  );
  assert.deepEqual(
    notices.map((e) => e.payload.stepCode),
    visited.filter(Boolean),
  );
  assert(
    notices.every(
      (e) => e.payload.issueId === view.issueId && e.entityId === view.caseId,
    ),
  );
  const drafts = notices.filter((e) => e.eventType === "flow.agent_woken");
  assert.deepEqual(
    drafts.map((e) => e.payload.agentId),
    f.wakeups,
  );
  for (const { payload } of drafts) {
    const binding = f.bindings.find((b) => b.agentId === payload.agentId);
    assert.equal(payload.roleKey, binding.roleKey);
    assert(binding.skills.includes(payload.skill));
  }
  const gateIds = notices
    .filter((e) => e.eventType === "flow.confirmation_requested")
    .map((e) => e.payload.confirmationId);
  assert.deepEqual(
    gateIds,
    f.cards.map((c) => c.id),
  );
  assert(!f.cards.some((c) => c.status === "pending"));
}
test("MCP and plugin: test handback, repeat QA, simulated receipt and separate final acceptance", (t) =>
  exercise(t, "pass"));
test("MCP and plugin: unhealthy simulated release cannot be accepted", (t) =>
  exercise(t, "fail"));
