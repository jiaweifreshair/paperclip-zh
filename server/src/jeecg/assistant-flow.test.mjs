import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  projectSteps,
  team,
} from "../../../deploy/zhimai-iteration/workflow.mjs";
import { createAssistantFlow } from "./assistant-flow.mjs";

const plugin = "plugins/zhimai.plugin-org/";
const input = {
  requestId: randomUUID(),
  title: "登录验证码过期提示",
  objective: "用户能分辨过期和输入错误",
  acceptance: "刷新后保留账号，清空过期验证码",
};

function board() {
  const companyId = randomUUID(),
    projectId = randomUUID();
  const userId = "jeecg:" + companyId + ":person";
  const project = {
    companyId,
    id: projectId,
    status: "in_progress",
    archivedAt: null,
  };
  const { roles, steps } = projectSteps(projectId);
  const scene = "rd_" + projectId.replaceAll("-", "");
  const def = {
    scene,
    id: randomUUID(),
    version: team.templateVersion,
    enabled: true,
    stepCount: steps.length,
    requireSource: false,
  };
  const active = { companyId, status: "active" };
  const governance = {
    admins: [{ ...active, userId }],
    memberRoles: Object.keys(roles).map((roleKey) => ({
      ...active,
      roleKey,
      userId: userId + "-other",
    })),
    identities: Object.keys(roles).map((roleKey) => ({
      ...active,
      roleKey,
      ownedByCompany: true,
      agentId: randomUUID(),
    })),
  };
  const receipt = {
    case: {
      id: randomUUID(),
      companyId,
      definitionId: def.id,
      scene,
      definitionVersion: def.version,
      linkedIssueId: randomUUID(),
      rev: 2,
      nextIndex: 0,
      state: "draft_pending",
    },
    currentStep: steps[0],
  };
  const live = structuredClone(receipt);
  const paths = [];
  const starts = [];
  const responses = {
    "data/flows": { definitions: [def] },
    "data/governance": governance,
    "actions/flow-start": receipt,
    "data/flow-detail": live,
  };
  async function call(path, body) {
    paths.push(path);
    if (path === "projects/" + projectId && body === undefined) return project;
    assert(path.startsWith(plugin));
    assert.equal(body.companyId, companyId);
    const action = path.slice(plugin.length);
    if (action === "actions/flow-start") starts.push(body.params);
    if (action === "data/flow-detail")
      assert.deepEqual(body.params, { caseId: receipt.case.id });
    if (action === "data/flows")
      assert.deepEqual(body.params, { scene, limit: 1 });
    if (action === "data/governance") assert.deepEqual(body.params, {});
    assert(Object.hasOwn(responses, action));
    return { data: structuredClone(responses[action]) };
  }
  const scope = { companyId, projectId, userId, call };
  return {
    scope,
    project,
    def,
    governance,
    receipt,
    live,
    paths,
    starts,
    steps,
    responses,
    flow: createAssistantFlow(scope),
  };
}

test("a verified principal starts only the project's native flow and reads the live revision", async () => {
  const { flow, scope, def, starts, paths, receipt, live, steps } = board();
  assert.equal(await flow.ready(), true);
  assert.equal(starts.length, 0);
  live.currentStep = steps[2];
  Object.assign(live.case, { nextIndex: 2, state: "review", rev: 4 });
  assert.deepEqual(await flow.start(input), {
    caseId: receipt.case.id,
    issueId: receipt.case.linkedIssueId,
    step: "G01",
  });
  const checks = [
    "projects/" + scope.projectId,
    plugin + "data/flows",
    plugin + "data/governance",
  ];
  assert.deepEqual(paths, [
    ...checks,
    ...checks,
    plugin + "actions/flow-start",
    plugin + "data/flow-detail",
  ]);
  assert.deepEqual(starts, [
    {
      scene: def.scene,
      version: def.version,
      materials: {
        需求:
          input.title +
          "。目标为" +
          input.objective +
          "。验收条件为" +
          input.acceptance,
      },
      idempotencyKey: starts[0].idempotencyKey,
    },
  ]);
  assert.match(
    starts[0].idempotencyKey,
    /^rd:rd_[a-f0-9]{32}:assistant:[a-f0-9]{64}$/,
  );
});

test("a project role may start, replay is stable, and another principal has a different key", async () => {
  const { flow, governance, scope, starts, live } = board();
  const first = await flow.start(input);
  assert.equal(first.step, "D00");
  live.currentStep = null;
  live.case.state = "done";
  live.case.rev += 8;
  const replay = await createAssistantFlow(scope).start(input);
  assert.deepEqual(replay, { ...first, step: null });
  await createAssistantFlow({
    ...scope,
    userId: governance.memberRoles[0].userId,
  }).start(input);
  await flow.start({ ...input, requestId: randomUUID() });
  assert.deepEqual(starts[0], starts[1]);
  assert.notEqual(starts[0].idempotencyKey, starts[2].idempotencyKey);
  assert.notEqual(starts[0].idempotencyKey, starts[3].idempotencyKey);
});

test("a lost reply can be reconciled without creating another native case", async () => {
  const { scope, receipt } = board();
  const cases = new Map();
  let attempts = 0;
  async function call(path, body) {
    if (path !== plugin + "actions/flow-start") return scope.call(path, body);
    attempts++;
    const { idempotencyKey: key, materials } = body.params;
    if (!cases.has(key)) {
      cases.set(key, materials.需求);
      throw new Error("connection lost after commit");
    }
    if (cases.get(key) !== materials.需求) throw new Error("conflict");
    return { data: { ...receipt, idempotentReplay: true } };
  }
  const reconnect = () => createAssistantFlow({ ...scope, call });
  await assert.rejects(reconnect().start(input), { status: 502 });
  assert.equal(attempts, 1);
  assert.equal((await reconnect().start(input)).caseId, receipt.case.id);
  await assert.rejects(reconnect().start({ ...input, title: "修改标题" }), {
    status: 502,
  });
  assert.equal(cases.size, 1);
});

test("rechecks the project, template, five bindings and principal before writing", async () => {
  for (const invalidate of [
    (b) => {
      b.project.id = randomUUID();
    },
    (b) => {
      b.project.companyId = randomUUID();
    },
    (b) => {
      b.project.archivedAt = new Date();
    },
    (b) => {
      b.project.pausedAt = new Date();
    },
    (b) => {
      b.project.status = "cancelled";
    },
    (b) => {
      b.def.scene += "other";
    },
    (b) => {
      b.def.companyId = randomUUID();
    },
    (b) => {
      b.def.enabled = false;
    },
    (b) => {
      b.def.requireSource = true;
    },
    (b) => {
      b.def.stepCount--;
    },
    (b) => {
      b.def.version += "-old";
    },
    (b) => {
      b.responses["data/flows"].definitions.push(b.def);
    },
    (b) => {
      b.governance.admins[0].status = "disabled";
    },
    (b) => {
      b.governance.admins[0].companyId = randomUUID();
    },
    (b) => {
      b.governance.admins = [];
      b.governance.memberRoles.push({
        companyId: b.scope.companyId,
        userId: b.scope.userId,
        status: "active",
        roleKey: "another_project",
      });
    },
    (b) => {
      b.governance.memberRoles[3].status = "revoked";
    },
    (b) => {
      b.governance.identities[0].companyId = randomUUID();
    },
    (b) => {
      b.governance.identities[1].ownedByCompany = false;
    },
    (b) => {
      b.governance.identities[2].status = "paused";
    },
    (b) => {
      b.governance.identities[3].agentId = b.governance.identities[0].agentId;
    },
    (b) => {
      b.governance.identities.push(b.governance.identities[3]);
    },
  ]) {
    const b = board();
    assert(await b.flow.ready());
    invalidate(b);
    await assert.rejects(b.flow.start(input), { status: 403 });
    assert.equal(await b.flow.ready(), false);
    assert.equal(b.starts.length, 0);
  }
});

test("rejects untrusted scopes, extra material, caller overrides and sensitive text before calls", async () => {
  const { flow, scope, paths } = board();
  assert.equal(
    await createAssistantFlow({ ...scope, projectId: "bad" }).ready(),
    false,
  );
  assert.equal(
    await createAssistantFlow({ ...scope, userId: "" }).ready(),
    false,
  );
  for (const patch of [
    { requestId: "bad" },
    { title: "a".repeat(81) },
    { acceptance: "" },
    { objective: "不应提交测试手机号 13800000000" },
    { objective: "password=sample" },
    { objective: "账号 example@example.org" },
    { role: "admin" },
    { action: "confirm" },
    { memory: "不可直接转发的记忆" },
    { companyId: randomUUID() },
  ])
    await assert.rejects(flow.start({ ...input, ...patch }), { status: 422 });
  assert.deepEqual(paths, []);
});

test("a mismatched receipt or stale readback never becomes a confirmed task or triggers a second write", async () => {
  for (const change of [
    (b) => {
      b.receipt.case.linkedIssueId = null;
    },
    (b) => {
      b.receipt.case.definitionId = randomUUID();
    },
    (b) => {
      b.live.case.id = randomUUID();
    },
    (b) => {
      b.live.case.companyId = randomUUID();
    },
    (b) => {
      b.live.case.linkedIssueId = randomUUID();
    },
    (b) => {
      b.live.case.scene = "other";
    },
    (b) => {
      b.live.case.rev--;
    },
    (b) => {
      b.live.currentStep.role = "other";
    },
    (b) => {
      b.live.case.state = "review";
    },
    (b) => {
      b.responses["data/flow-detail"] = null;
    },
  ]) {
    const b = board();
    change(b);
    await assert.rejects(b.flow.start(input), { status: 502 });
    assert.equal(b.starts.length, 1);
  }
});

test("native failures do not expose credentials or imply that a submitted request can be retried blindly", async () => {
  const { scope } = board();
  let attempts = 0;
  const flow = createAssistantFlow({
    ...scope,
    async call(path, body) {
      if (path === plugin + "actions/flow-start") {
        attempts++;
        throw new Error("upstream private data");
      }
      return scope.call(path, body);
    },
  });
  await assert.rejects(
    flow.start(input),
    (e) =>
      e.status === 502 &&
      !e.message.includes("private") &&
      e.message.includes("原请求编号"),
  );
  assert.equal(attempts, 1);
});
