import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createService } from "./mcp.mjs";
import { projectSteps, team } from "./workflow.mjs";
function board() {
  const companyId = randomUUID(),
    projectId = randomUUID(),
    caseId = randomUUID(),
    scope = { companyId, projectId };
  const { key, steps } = projectSteps(projectId);
  const scene = "rd_" + projectId.replaceAll("-", "");
  const env = {
    PAPERCLIP_PROJECT_ID: projectId,
    PAPERCLIP_COMPANY_ID: companyId,
    PAPERCLIP_URL: "https://board.invalid",
    PAPERCLIP_TOKEN: randomUUID(),
    PAPERCLIP_ENABLE_WRITES: "1",
  };
  const state = {
    time: 1234,
    requests: [],
    actions: [],
    definitions: [
      {
        id: randomUUID(),
        scene,
        version: team.templateVersion,
        enabled: true,
        stepCount: 12,
      },
    ],
    members: team.roleBindings.map((b) => ({
      roleKey: key(b.role),
      status: "active",
      userId: "Justin",
      companyId,
    })),
    view: {
      case: {
        id: caseId,
        companyId,
        scene,
        definitionVersion: team.templateVersion,
        rev: 2,
        state: "draft_pending",
        nextIndex: 0,
        manualTransfer: false,
      },
      currentStep: steps[0],
      steps: [],
    },
  };
  const identities = state.members.map((m) => ({
    ...m,
    ownedByCompany: true,
    agentId: randomUUID(),
  }));
  async function transport(url, init) {
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "POST");
    const { companyId: target, params } = JSON.parse(init.body);
    assert.equal(target, companyId);
    const path = new URL(url).pathname.split("/").slice(-2).join("/");
    state.requests.push(path);
    const ok = (data) => Response.json({ data });
    if (path === "data/flows")
      return ok({ definitions: state.definitions, cases: [] });
    if (path === "data/governance")
      return ok({ identities, memberRoles: state.members });
    if (path === "data/flow-detail") return ok(state.view);
    state.actions.push({ path, params });
    throw Error("private error " + env.PAPERCLIP_TOKEN);
  }
  const session = (overrides = {}) => {
    const { invoke } = createService({
      env: { ...env, ...overrides },
      transport,
      now: () => state.time,
    });
    return {
      status: (args = {}) => invoke("zhimai_dev_status", { ...scope, ...args }),
      preview: (change) => invoke("zhimai_dev_preview", { ...scope, change }),
      apply: (digest) =>
        invoke("zhimai_dev_apply", { ...scope, approved: true, digest }),
    };
  };
  const start = {
    action: "start",
    requestId: randomUUID(),
    title: "需求预览",
    objective: "核对计划",
    acceptance: "同名任务目标可区分",
  };
  const draft = {
    caseId,
    action: "draft",
    step: "D00",
    expectedRev: 2,
    evidence: "先复现用户反馈的问题",
  };
  return { scope, session, env, state, steps, start, draft, ...session() };
}
test("no host commands, identity overrides, foreign scopes or synthetic QA results", async () => {
  const f = board();
  for (const args of [
    { companyId: randomUUID() },
    { projectId: randomUUID() },
    { userId: "Justin" },
    { url: "https://other.invalid" },
  ])
    assert.ok((await f.status(args)).error);
  for (const args of [
    { ...f.start, caller: { isAdmin: true } },
    { ...f.start, objective: "口令=secret" },
    { ...f.draft, root: "." },
    {
      action: "test",
      expectedRev: 2,
      caseId: f.draft.caseId,
      candidate: "a".repeat(64),
      verdict: "pass",
    },
  ])
    assert.ok((await f.preview(args)).error);
  assert.deepEqual(f.state.requests, []);
});
test("start checks five active role pairs and invalidates the reviewed digest on reassignment", async () => {
  const f = board();
  const { digest } = await f.preview(f.start);
  assert.ok(digest);
  f.state.members[2].userId = "Another member";
  assert.ok((await f.apply(digest)).error);
  f.state.members[2].status = "revoked";
  assert.equal((await f.status()).ready, false);
  assert.ok((await f.preview(f.start)).error);
  assert.equal(f.state.actions.length, 0);
});
test("write disabled, expired, cross-session or replaced authorizations cannot advance a case", async () => {
  const f = board();
  const readonly = f.session({ PAPERCLIP_ENABLE_WRITES: "0" });
  assert.ok(
    (await readonly.apply((await readonly.preview(f.start)).digest)).error,
  );
  const old = await f.preview(f.start);
  assert.ok((await f.session().apply(old.digest)).error);
  await f.preview(f.draft);
  assert.ok((await f.apply(old.digest)).error);
  const { digest } = await f.preview(f.start);
  f.state.time += 900000;
  assert.ok((await f.apply(digest)).error);
  assert.equal(f.state.actions.length, 0);
});
test("case scope, live revision and the human decision channel are enforced before writing", async () => {
  const f = board();
  const { digest } = await f.preview(f.draft);
  const v = f.state.view;
  v.case.rev++;
  assert.ok((await f.apply(digest)).error);
  v.case.nextIndex = 2;
  v.currentStep = f.steps[2];
  v.case.state = "review";
  const gate = {
    ...f.draft,
    action: "confirm",
    step: "G01",
    expectedRev: 3,
    decision: "通过",
  };
  const p = await f.preview(gate);
  assert.equal(p.writesEnabled, false);
  assert.ok((await f.apply(p.digest)).error);
  v.case.companyId = randomUUID();
  assert.ok((await f.status({ caseId: f.draft.caseId })).error);
  assert.equal(f.state.actions.length, 0);
});
test("uncertain writes are redacted, consumed and never retried by the service", async () => {
  const f = board();
  const { digest } = await f.preview(f.draft);
  const result = await f.apply(digest);
  assert.match(result.error, /尚未核实/);
  assert(!JSON.stringify(result).includes(f.env.PAPERCLIP_TOKEN));
  assert.ok((await f.apply(digest)).error);
  assert.equal(f.state.actions.length, 1);
  const [{ params, path }] = f.state.actions;
  assert.equal(path, "actions/flow-draft");
  assert.deepEqual(Object.keys(params).sort(), [
    "caseId",
    "draftText",
    "expectedRev",
    "idempotencyKey",
  ]);
});
test("a previous passing draft cannot clear a new candidate or a release with the wrong digest", async () => {
  const f = board(),
    v = f.state.view;
  const a = "a".repeat(64),
    b = "b".repeat(64);
  const draft = (stepCode, ...parts) => ({
    stepCode,
    kind: "draft",
    sanitizedSummary: ["rd1", ...parts].join("|") + " 测试",
  });
  v.steps = [
    draft("D02", a),
    draft("D03", a, "pass", 6, 0),
    draft("D02", b),
    draft("D03", a, "pass", 6, 0),
  ];
  v.case.nextIndex = 5;
  v.currentStep = f.steps[5];
  v.case.state = "review";
  const read = () => f.status({ caseId: f.draft.caseId });
  assert.equal((await read()).recommendation, "退回");
  assert.ok(
    (
      await f.preview({
        ...f.draft,
        action: "confirm",
        step: "G03",
        decision: "通过",
      })
    ).error,
  );
  v.steps.push(
    draft("D03", b, "pass", 6, 0),
    draft("D04", b, a),
    draft("RELEASE", a, b, "pass"),
  );
  v.case.nextIndex = 9;
  v.currentStep = f.steps[9];
  assert.equal((await read()).recommendation, "异常转人工");
  assert.ok(
    (
      await f.preview({
        ...f.draft,
        action: "confirm",
        step: "G_RELEASE",
        decision: "已上线",
      })
    ).error,
  );
  assert.equal(f.state.actions.length, 0);
});
