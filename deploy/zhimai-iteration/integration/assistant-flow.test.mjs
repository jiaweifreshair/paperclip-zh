import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createAssistantFlow } from "../../../server/src/jeecg/assistant-flow.mjs";
import { createDevLoop } from "../dev-loop.mjs";
import { requestFor } from "../import-client.mjs";
import { projectSteps } from "../workflow.mjs";
import { fixture } from "./worker.mjs";

test("assistant starts one native case, hands off D00 and D01, then waits for G01", async (t) => {
  const f = await fixture(t);
  const { env, memberId, scope, transport } = f;
  const { companyId, projectId } = scope;
  // The fixture supplies an isolated test member and issue callbacks. Only
  // project metadata is stubbed here. All plugin operations run against SQL.
  const native = requestFor(env.PAPERCLIP_URL, env.PAPERCLIP_TOKEN, transport);
  const call = (path, body) => {
    if (path === "projects/" + projectId && body === undefined)
      return {
        id: projectId,
        companyId,
        status: "in_progress",
        archivedAt: null,
        pausedAt: null,
      };
    return native.call(path, body);
  };
  const assistant = () =>
    createAssistantFlow({ ...scope, userId: memberId, call });
  const requirement = {
    requestId: randomUUID(),
    title: "改进登录提示",
    objective: "区分验证码过期和输入错误",
    acceptance: "刷新验证码后保留账号并清空旧验证码",
  };
  assert.equal(await assistant().ready(), true);
  assert.equal(f.issues.size, 0);
  const started = await assistant().start(requirement);
  assert.equal(started.step, "D00");
  assert.deepEqual(await assistant().start(requirement), started);
  assert.equal(f.issues.size, 1);
  assert.equal(f.issues.get(started.issueId).originId, started.caseId);
  const { key } = projectSteps(projectId);
  const agent = (role) =>
    f.bindings.find((b) => b.roleKey === key(role)).agentId;
  assert.deepEqual(f.wakeups, [agent("rd_biz")]);
  assert.equal(f.cards.length, 0);

  // Simulate the two role submissions through the existing development tools.
  // Their completion is independent of the assistant's start permission.
  const invoke = createDevLoop({ env, transport, now: Date.now });
  const status = () =>
    invoke("zhimai_dev_status", { ...scope, caseId: started.caseId });
  for (const [step, evidence] of [
    ["D00", "运营复现了验证码过期时仍提示账号错误的问题。"],
    ["D01", "产品验收要求区分过期与输入错误，刷新时保留账号并清空验证码。"],
  ]) {
    const view = await status();
    assert.equal(view.step, step);
    assert.equal(view.state, "draft_pending");
    const change = {
      action: "draft",
      step,
      evidence,
      caseId: started.caseId,
      expectedRev: view.rev,
    };
    const plan = await invoke("zhimai_dev_preview", { ...scope, change });
    assert(!plan.error, plan.error);
    const result = await invoke("zhimai_dev_apply", {
      ...scope,
      digest: plan.digest,
      approved: true,
    });
    assert.equal(result.applied, true, result.error);
    assert.equal(result.caseId, started.caseId);
    assert(result.rev > view.rev);
  }

  const pending = await status();
  assert.equal(pending.state, "review");
  assert.equal(pending.step, "G01");
  // A replay after handoff must return the live gate, not the old D00 receipt.
  assert.deepEqual(await assistant().start(requirement), {
    ...started,
    step: "G01",
  });
  assert.deepEqual(await status(), pending);
  assert.equal(f.issues.size, 1);
  assert.equal(f.issues.get(started.issueId).status, "in_review");
  assert.deepEqual(f.wakeups, [agent("rd_biz"), agent("rd_pm")]);
  assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0].id, pending.approvalId);
  assert.equal(f.cards[0].issueId, started.issueId);
  assert.equal(f.cards[0].status, "pending");
  const notices = (await f.events()).filter((event) =>
    ["flow.agent_woken", "flow.confirmation_requested"].includes(
      event.eventType,
    ),
  );
  assert.deepEqual(
    notices.map((event) => event.payload.stepCode),
    ["D00", "D01", "G01"],
  );
  assert(
    notices.every(
      (event) =>
        event.entityId === started.caseId &&
        event.payload.issueId === started.issueId,
    ),
  );
});
