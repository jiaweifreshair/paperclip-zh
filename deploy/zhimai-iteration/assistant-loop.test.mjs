import assert from "node:assert/strict";
import { test } from "node:test";
import { createLoop, dispatch, steps } from "./assistant-loop.mjs";
import { projectSteps } from "./workflow.mjs";

const owner = "Justin";
const scope = { projectId: "project-a", taskId: "task-1", owner };
const fresh = () => createLoop(scope);
const request = (s, impact, id = "req-" + s.history.length) =>
  dispatch(s, { type: "request", id, impact, text: "补充使用场景" }, owner);
function act(s, value) {
  const { id: ticket, assignee, options } = s.pending;
  const event = { ticket, id: "event-" + s.history.length };
  return dispatch(
    s,
    options.length
      ? { ...event, type: "decision", decision: value ?? options[0] }
      : { ...event, type: "result", text: "本地模拟回执", ok: value ?? true },
    assignee,
  );
}
function at(code) {
  let s = request(fresh());
  for (const stage of steps) {
    assert.equal(s.step, stage.code);
    if (s.step === code) return s;
    s = act(s);
  }
  assert.equal(code, "done");
  return s;
}

test("browser rehearsal follows the project workflow and keeps all notices passive", () => {
  const { steps: canonical } = projectSteps(
    "00000000-0000-0000-0000-000000000001",
  );
  assert.deepEqual(
    steps,
    canonical.map(({ code, role, name, options = [] }) => ({
      code,
      name,
      role: role.slice(0, -33),
      options,
    })),
  );
  let s = request(fresh(), "发布");
  const roles = new Set();
  for (const { code, options } of steps) {
    assert.equal(s.step, code);
    assert.equal(s.version, 1);
    assert.equal(s.approvals.length, Number(options.length > 0));
    assert.equal(
      s.outbox.length,
      Number(!options.length && code !== "RELEASE"),
    );
    if (s.approvals.length) assert.equal(s.approvals[0].assignee, owner);
    if (s.outbox.length) roles.add(s.outbox[0].assignee);
    assert.equal(s.released, false);
    const before = structuredClone(s);
    const next = act(s);
    assert.deepEqual(s, before);
    s = next;
  }
  assert.equal(roles.size, 5);
  assert.equal(s.status, "done");
  assert.equal(s.pending, null);
  assert.equal(s.approvals.length + s.outbox.length, 0);
  assert.equal(s.simulation, true);
  assert.equal(s.released, false);
  assert.equal(s.notices.length, 13);
  assert(s.notices.every((n) => !n.ticket && !n.options));
});

test("a supplement creates a version, retaining the project and invalidating old tickets", () => {
  const s = at("G04");
  for (const [impact, step] of [
    ["需求", "D00"],
    ["开发", "D02"],
    ["验收", "D03"],
    ["发布", "D04"],
    [undefined, "D00"],
    ["invalid", "D00"],
    ["__proto__", "D00"],
  ]) {
    const next = request(s, impact);
    assert.equal(next.step, step);
    assert.equal(next.projectId, s.projectId);
    assert.equal(next.taskId, s.taskId);
    assert.equal(next.requests.length, 2);
    assert.equal(next.version, 2);
    assert.equal(next.approvals.length, 0);
    const replay = {
      id: "later",
      type: "decision",
      ticket: s.pending.id,
      decision: "批准发布",
    };
    assert.equal(dispatch(next, replay, owner), next);
    if (step === "D04") {
      const gate = act(next);
      assert.equal(gate.step, "G04");
      assert.equal(dispatch(gate, replay, owner), gate);
    }
  }
  assert.equal(request(at("done")).step, "D00");
  assert.equal(request(at("G01"), "发布").step, "G01");
  assert.equal(request(at("D02"), "验收").step, "D02");
  assert.equal(request(at("D03"), "发布").step, "D03");
});

test("events are idempotent and isolated across actors, versions, tasks and projects", () => {
  const s = request(fresh(), "需求", "a");
  const next = request(s, "开发", "b");
  assert.equal(request(next, "发布", "a"), next);
  assert.equal(request(next, "需求", "b"), next);
  assert.equal(next.step, s.step);
  const result = {
    id: "c",
    type: "result",
    ticket: next.pending.id,
    ok: true,
    text: "虚构反馈",
  };
  assert.equal(dispatch(next, result, "rd_dev"), next);
  assert.equal(dispatch(next, { ...result, ok: undefined }, "rd_biz"), next);
  assert.equal(dispatch(next, { ...result, text: "  " }, "rd_biz"), next);
  for (const stale of [
    { ticket: s.pending.id },
    { projectId: "elsewhere" },
    { taskId: "other" },
    { version: 1 },
  ])
    assert.equal(dispatch(next, { ...result, ...stale }, "rd_biz"), next);
  for (const different of [{ projectId: "elsewhere" }, { taskId: "other" }]) {
    const other = request(
      request(createLoop({ ...scope, ...different }), "需求", "a"),
      "开发",
      "b",
    );
    assert.equal(dispatch(other, result, "rd_biz"), other);
  }
  const handled = dispatch(next, result, "rd_biz");
  assert.equal(handled.step, "D01");
  assert.equal(dispatch(handled, result, "rd_biz"), handled);
  assert.equal(
    dispatch(next, { id: "c", type: "request", text: "新要求" }, "rd_pm"),
    next,
  );
  assert.throws(() => createLoop({ ...scope, owner: "rd_ops" }));
});

test("only the designated person can decide, and returning to a gate rotates its ticket", () => {
  for (const [code, decision, target] of [
    ["G01", "退回", "D01"],
    ["G03", "退回", "D02"],
    ["G04", "退回", "D04"],
    ["G04", "退回开发", "D02"],
    ["G05", "重新分析", "D01"],
  ]) {
    const s = at(code);
    const e = {
      id: "x",
      type: "decision",
      ticket: s.pending.id,
      actor: owner,
      decision,
    };
    for (const who of [
      "rd_pm",
      "rd_qa",
      "rd_dev",
      "rd_ops",
      "rd_biz",
      "simulator",
      "other",
    ])
      assert.equal(dispatch(s, e, who), s);
    assert.equal(dispatch(s, { ...e, ticket: s.notices.at(-1).id }, owner), s);
    assert.equal(dispatch(s, { ...e, decision: "跳过" }, owner), s);
    const next = act(s, decision);
    assert.equal(next.step, target);
    if (target === "D04") {
      const revisited = act(next);
      assert.equal(revisited.step, code);
      assert.notEqual(revisited.pending.id, s.pending.id);
      assert.equal(dispatch(revisited, e, owner), revisited);
    }
  }
});

test("failed evidence cannot be approved, including after a late-stage amendment", () => {
  for (const [code, success, correction] of [
    ["D01", "通过", "退回"],
    ["D03", "通过", "退回"],
    ["D04", "批准发布", "退回"],
    ["D05", "通过", "重新分析"],
  ]) {
    const s = act(at(code), false);
    assert.equal(act(s, success), s);
    assert(s.pending.options.includes(correction));
    if (code === "D03") {
      const next = request(s, "发布");
      assert.equal(act(next, success), next);
      assert.equal(act(next, correction).step, "D02");
    }
  }
  const dev = at("D02");
  const failed = act(dev, false);
  assert.equal(failed.step, "D02");
  assert.notEqual(failed.pending.id, dev.pending.id);
});

test("release is simulation-only and a failed receipt cannot be retried automatically", () => {
  const s = at("RELEASE");
  assert.equal(s.status, "simulation");
  const event = {
    id: "receipt",
    type: "result",
    ticket: s.pending.id,
    ok: true,
    text: "虚构回执",
  };
  for (const who of [owner, "rd_ops", "rd_qa"])
    assert.equal(dispatch(s, event, who), s);
  const failed = act(s, false);
  assert.deepEqual(failed.pending.options, ["异常转人工"]);
  assert.equal(act(failed, "已上线"), failed);
  const amended = request(failed);
  assert.deepEqual(amended.pending.options, ["异常转人工"]);
  const manual = act(amended);
  assert.equal(manual.status, "manual");
  assert.equal(request(manual, "发布").status, "manual");
  assert.equal(manual.released, false);
  assert.equal(manual.pending, null);
});

test("every amendment invalidates every previous decision or result, also after JSON reload", () => {
  for (const { code } of steps) {
    const s = at(code);
    const { id: ticket, assignee, options } = s.pending;
    const old = options.length
      ? { type: "decision", id: "late", ticket, decision: options[0] }
      : { type: "result", id: "late", ticket, text: "迟到的回执", ok: true };
    for (const impact of ["需求", "开发", "验收", "发布"]) {
      const amended = JSON.parse(JSON.stringify(request(s, impact)));
      assert.notEqual(amended.pending.id, ticket);
      assert.equal(dispatch(amended, old, assignee), amended);
      assert.equal(amended.approvals.length + amended.outbox.length, 1);
      assert.equal(amended.pending.version, amended.version);
    }
  }
});
