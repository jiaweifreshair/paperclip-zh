import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createAssistant } from "../../../server/src/jeecg/assistant.mjs";
import { createAssistantFlow } from "../../../server/src/jeecg/assistant-flow.mjs";
import { createDevLoop } from "../dev-loop.mjs";
import { requestFor } from "../import-client.mjs";
import { projectSteps } from "../workflow.mjs";
import { fixture } from "./worker.mjs";

test("Xingyao chat starts one confirmed native case, hands off D00 and D01, then waits for G01", async (t) => {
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
  const state = { revision: 0, memories: [], events: [], tasks: [] };
  let requirement;
  const service = createAssistant({
    memberId,
    companyId,
    store: async (_, fn) => fn(state),
    index: { search: async () => [] },
    projects: async () => [{ id: projectId, name: "智脉测试", documents: [] }],
    flow: (context) => {
      const live = createAssistantFlow(context);
      return {
        ...live,
        start(args) {
          requirement = args;
          return live.start(args);
        },
      };
    },
  });
  const web = {
    memberId,
    companyId,
    sessionId: randomUUID(),
    issuer: "https://issuer.invalid",
    tenant: 1001,
    userId: memberId,
    call,
    dispatch: true,
  };
  assert.equal(await assistant().ready(), true);
  const { accountKey } = await service(web, { action: "availability" });
  const chat = await service(
    web,
    {
      action: "chat",
      turnId: randomUUID(),
      projectId,
      sourceIds: [],
      previousDigest: null,
      askModel: false,
      text: "修复注册页面发送验证码失败的问题，提升新用户转化率",
    },
    accountKey,
  );
  assert.equal(chat.plan.canDispatch, true);
  assert.deepEqual(chat.tools, ["xingyao_plan"]);
  assert.equal(chat.plan.skillPreview.length, 7);
  const estimate = (step) =>
    chat.plan.skillPreview.find((s) => s.step === step).skills;
  assert(estimate("D00").some((s) => s.name === "product-marketing"));
  assert(estimate("D02").some((s) => s.name === "tdd"));
  assert(!JSON.stringify(chat.plan.skillPreview).includes("instruction"));
  assert.equal(f.issues.size, 0);
  assert.equal(f.wakeups.length, 0);
  const submit = {
    action: "dispatch",
    digest: chat.plan.digest,
    confirmed: true,
  };
  const started = await service(web, submit, accountKey);
  assert.deepEqual(await service(web, submit, accountKey), started);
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
    ["D00", "运营复现了注册页验证码发送失败，转化效果待核实。"],
    ["D01", "产品验收要求验证重试及原有正常注册路径。"],
  ]) {
    const view = await status();
    assert.equal(view.step, step);
    assert.equal(view.state, "draft_pending");
    const actor = step === "D00" ? agent("rd_biz") : agent("rd_pm");
    const current = await f.readAsAgent(started.caseId, started.issueId, actor);
    const chosen = current.draftContext.selectedSkills;
    assert(chosen.every((s) => s.instruction.length > 10));
    assert.deepEqual(
      chosen.map(({ name, family, title, reason }) => ({
        name,
        family,
        title,
        reason,
      })),
      estimate(step),
    );
    const other = await f.readAsAgent(
      started.caseId,
      started.issueId,
      agent("rd_ops"),
    );
    assert.equal(other.draftContext?.selectedSkills, undefined);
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
  const gate = await f.readAsAgent(
    started.caseId,
    started.issueId,
    agent("rd_pm"),
  );
  assert.equal(gate.draftContext, null);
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
