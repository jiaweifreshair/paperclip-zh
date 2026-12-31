import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createService } from "../mcp.mjs";
import { fixture } from "./worker.mjs";

const hash = (data) => createHash("sha256").update(data).digest("hex");
const initial = "export const cost = (spend, leads) => spend;\n";
const reviewed = "export const cost = (spend, leads) => spend / leads;\n";
const qa = { step: "D03" };
const ops = {
  step: "D04",
  environment: "staging",
  rollback: "恢复上次通过测试的模拟制品。",
  artifact: hash("simulated-artifact:" + reviewed),
};

// A real subprocess, but no real credentials, Codex account or model. The
// production MCP transport here is the same isolated worker as worker.test.
async function codingFixture(t) {
  const f = await fixture(t);
  const home = await mkdtemp(join(tmpdir(), "zhimai-operator-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "project"),
    state = join(home, "receipts");
  await mkdir(root, { mode: 0o700 });
  await mkdir(state, { mode: 0o700 });
  const file = "cost.mjs",
    suite = "cost.test.mjs";
  const source = join(root, file),
    binary = join(home, "stand-in.mjs");
  await writeFile(source, initial);
  await writeFile(
    join(root, suite),
    [
      'import {test} from "node:test";',
      'import assert from "node:assert/strict";',
      'import {cost} from "./cost.mjs";',
      'test("cost per lead", () => assert.equal(cost(120,6),20));',
    ].join("\n"),
  );
  await writeFile(
    binary,
    [
      "#!" + process.execPath,
      'import {appendFileSync,readFileSync,writeFileSync} from "node:fs";',
      "const args=process.argv.slice(2);",
      'if (args[0]==="--version"){console.log("codex-cli 0.180.0");process.exit(0)}',
      'if (args.join(" ")==="login status"){console.error("Logged in using ChatGPT");process.exit(0)}',
      'if (args[0]!=="exec" || process.env.PAPERCLIP_TOKEN) process.exit(1);',
      'const input=JSON.parse(readFileSync(0,"utf8").trim().split("\\n").at(-1));',
      'const step=input.step??"D02";',
      'appendFileSync(process.env.HOME+"/calls",step+"\\n");',
      'const isEdit=step==="D02";',
      'const out=isEdit ? {before:"=> spend;",after:"=> spend / leads;"} : {summary:"人工核实 "+step+" 的检查范围。",risks:["零条线索场景未覆盖。"],checks:["补充边界测试。"]};',
      'writeFileSync(process.env.HOME+"/"+step+".json",JSON.stringify(input));',
      'writeFileSync(args[args.indexOf("--output-last-message")+1],JSON.stringify(out));',
    ].join("\n"),
    { mode: 0o700 },
  );
  Object.assign(f.env, {
    HOME: home,
    PAPERCLIP_TEST_ROOT: root,
    PAPERCLIP_CODEX_CLI: binary,
    PAPERCLIP_CODEX_ENABLED: "1",
    PAPERCLIP_CODEX_OPERATOR_ID: f.memberId,
    PAPERCLIP_CODEX_STATE: state,
    PAPERCLIP_CODEX_FILE: file,
    PAPERCLIP_CODEX_DAILY_LIMIT: "3",
    PAPERCLIP_TEST_PROFILE: JSON.stringify({
      name: "lead-cost",
      tests: [suite],
      inputs: [file],
      minimum: 1,
    }),
  });
  return {
    ...f,
    source,
    state,
    calls: () => readFile(join(home, "calls"), "utf8"),
    input: async (step) =>
      JSON.parse(await readFile(join(home, step + ".json"), "utf8")),
  };
}

test("one isolated Codex invocation per D02, D03 and D04 on the same case, then stop at release approval", async (t) => {
  const f = await codingFixture(t);
  const { scope, env } = f,
    { projectId } = scope;
  const { invoke } = createService(f);
  const call = async (op, args) => {
    const result = await invoke("zhimai_" + op, args);
    assert(!result.error, op + ": " + result.error);
    return result;
  };
  const status = await call("codex_status", {});
  assert.equal(status.authenticated, true);
  assert.equal(status.fallback, false);
  assert.equal(status.dailyLimit, 3);
  let view;
  async function advance(action, fields) {
    const change = {
      action,
      ...(view ? { caseId: view.caseId, expectedRev: view.rev } : {}),
      ...fields,
    };
    const { digest } = await call("dev_preview", { ...scope, change });
    const next = await call("dev_apply", { ...scope, digest, approved: true });
    if (view) {
      assert.equal(next.caseId, view.caseId);
      assert.equal(next.issueId, view.issueId);
      assert(next.rev > view.rev);
    }
    view = next;
  }
  const job = () => ({
    ...scope,
    caseId: view.caseId,
    expectedRev: view.rev,
    instruction: "计算每条线索成本，应将总消耗除以线索数。",
  });
  const block = async (invoke, args) =>
    assert.ok((await invoke("zhimai_codex_preview", args)).error);
  async function reviewStage(review) {
    const args = { ...job(), review };
    await block(other.invoke, args);
    await block(invoke, { ...args, expectedRev: view.rev - 1 });
    const plan = await call("codex_preview", args);
    assert.equal(plan.step, review.step);
    assert.equal(plan.agentId, f.wakeups.at(-1));
    assert.equal(plan.operator, f.memberId);
    const grant = { ...args, digest: plan.digest, approved: true };
    // The previous stage's approval cannot authorize this review.
    assert.ok((await invoke("zhimai_codex_run", grant)).error);
    env.PAPERCLIP_CODEX_APPROVAL = plan.digest;
    assert.equal((await call("codex_preview", args)).digest, plan.digest);
    const result = await call("codex_run", grant);
    assert.equal(result.step, review.step);
    assert.equal(result.testsRun, review.step === "D03");
    assert.equal(result.submitted, false);
    assert.equal(result.applied, false);
    assert.equal(result.artifact, plan.digest + "/review.json");
    assert.equal(
      result.review.summary,
      "人工核实 " + review.step + " 的检查范围。",
    );
    assert.deepEqual(result.review.risks, ["零条线索场景未覆盖。"]);
    assert.deepEqual(result.review.checks, ["补充边界测试。"]);
    assert.deepEqual(
      JSON.parse(await readFile(join(f.state, result.artifact), "utf8")),
      result.review,
    );
    const current = await call("dev_status", { ...scope, caseId: view.caseId });
    assert.equal(current.step, view.step);
    assert.equal(current.rev, view.rev);
    assert.equal(await readFile(f.source, "utf8"), reviewed);
    assert.ok((await invoke("zhimai_codex_run", grant)).error);
    // Even a fresh preview of the same digest must not repeat the call.
    assert.equal((await call("codex_preview", args)).digest, plan.digest);
    assert.ok((await invoke("zhimai_codex_run", grant)).error);
    return result;
  }
  await advance("start", {
    requestId: randomUUID(),
    title: "修复单条成本",
    objective: "返回平均线索成本",
    acceptance: "消耗一百二十，六条线索应平均二十。",
  });
  assert.equal(view.step, "D00");
  await block(invoke, job());
  await advance("draft", {
    step: "D00",
    evidence: "汇总消耗被误当作单条线索成本。",
  });
  await advance("draft", {
    step: "D01",
    evidence: "采用总消耗除以有效线索数的计算方法。",
  });
  assert.equal(view.step, "G01");
  await block(invoke, job());
  await advance("confirm", {
    step: "G01",
    decision: "通过",
    evidence: "模拟确认需求与修复范围。",
  });
  assert.equal(view.step, "D02");
  await block(invoke, { ...job(), review: qa });
  await block(invoke, { ...job(), review: ops });
  const red = await call("dev_test", { projectId });
  assert.equal(red.verdict, "fail");
  assert.equal(red.failed, 1);
  const args = job();
  await block(invoke, { ...args, expectedRev: view.rev - 1 });
  const other = createService({
    ...f,
    env: { ...env, PAPERCLIP_CODEX_OPERATOR_ID: randomUUID() },
  });
  await block(other.invoke, args);
  const first = await call("codex_preview", args);
  assert.equal(first.sourceSha256, hash(initial));
  assert.equal(first.operator, f.memberId);
  assert.equal(first.agentId, f.wakeups.at(-1));
  const grant = { ...args, digest: first.digest, approved: true };
  // A tool flag alone is not the operator's grant.
  assert.ok((await invoke("zhimai_codex_run", grant)).error);
  await assert.rejects(f.calls(), { code: "ENOENT" });
  env.PAPERCLIP_CODEX_APPROVAL = first.digest;
  assert.equal((await call("codex_preview", args)).digest, first.digest);
  const receipt = await call("codex_run", grant);
  assert.equal(receipt.applied, false);
  assert.equal(receipt.submitted, false);
  assert.equal(receipt.testsRun, false);
  assert.equal(receipt.rev, view.rev);
  assert.equal(receipt.original, hash(initial));
  assert.equal(receipt.candidateSha256, hash(reviewed));
  const fresh = await call("dev_status", { ...scope, caseId: view.caseId });
  assert.equal(fresh.step, "D02");
  assert.equal(fresh.rev, view.rev);
  assert.equal(await readFile(f.source, "utf8"), initial);
  assert.equal((await call("dev_test", { projectId })).verdict, "fail");
  assert.ok((await invoke("zhimai_codex_run", grant)).error);
  assert.equal(await f.calls(), "D02\n");
  const devInput = await f.input("D02");
  assert.equal(devInput.source, initial);
  assert.equal(devInput.instruction, args.instruction);

  // The reviewer verifies the exact text of the isolated fixture before
  // accepting it. Neither the CLI nor the MCP tool modifies the checkout.
  const staged = join(f.state, receipt.artifact);
  assert.equal(await readFile(staged, "utf8"), reviewed);
  await copyFile(staged, f.source);
  const green = await call("dev_test", { projectId });
  assert.equal(green.verdict, "pass");
  assert.equal(green.passed, 1);
  assert.notEqual(red.candidate, green.candidate);
  await advance("develop", {
    candidate: green.candidate,
    evidence: "已逐行核对候选，单条成本现按线索数计算。",
  });
  assert.equal(view.step, "D03");
  await block(invoke, job());
  await block(invoke, { ...job(), review: ops });
  await block(invoke, { ...job(), review: { ...qa, verdict: "pass" } });
  const qaResult = await reviewStage(qa);
  const qaInput = await f.input("D03");
  assert.equal(qaInput.source, reviewed);
  for (const tests of [qaInput.tests, qaResult.tests]) {
    assert.equal(tests.candidate, green.candidate);
    assert.equal(tests.verdict, "pass");
  }
  assert.equal(await f.calls(), "D02\nD03\n");
  await advance("test", { candidate: green.candidate });
  assert.equal(view.step, "G03");
  await block(invoke, { ...job(), review: ops });
  assert.equal(view.test.candidate, green.candidate);
  assert.equal(view.test.verdict, "pass");
  await advance("confirm", {
    step: "G03",
    decision: "通过",
    evidence: "独立测试通过，只授权进入预检。",
  });
  assert.equal(view.step, "D04");
  await block(invoke, job());
  await block(invoke, { ...job(), review: qa });
  await block(invoke, { ...job(), review: { ...ops, artifact: "incomplete" } });
  await reviewStage(ops);
  const opsInput = await f.input("D04");
  assert(!Object.hasOwn(opsInput, "source"));
  assert.equal(opsInput.tests.candidate, green.candidate);
  assert.equal(opsInput.tests.verdict, "pass");
  for (const [key, value] of Object.entries(ops))
    assert.equal(opsInput[key], value);
  // A fourth grant cannot exceed the budget shared by all three roles.
  const extra = {
    ...job(),
    review: ops,
    instruction: "再次核对本次模拟发布风险。",
  };
  const proposal = await call("codex_preview", extra);
  env.PAPERCLIP_CODEX_APPROVAL = proposal.digest;
  const denied = await invoke("zhimai_codex_run", {
    ...extra,
    digest: proposal.digest,
    approved: true,
  });
  assert.match(denied.error, /上限/);
  await advance("preflight", {
    candidate: green.candidate,
    artifact: ops.artifact,
    environment: ops.environment,
    rollback: ops.rollback,
    evidence: "人工完成模拟预检，等待发布负责人决定。",
  });
  assert.equal(view.step, "G04");
  assert.equal(view.artifact, ops.artifact);
  for (const args of [
    job(),
    { ...job(), review: qa },
    { ...job(), review: ops },
  ])
    await block(invoke, args);
  assert.equal(view.accepted, false);
  assert.equal(f.issues.size, 1);
  assert.equal(await f.calls(), "D02\nD03\nD04\n");
  assert.deepEqual(
    f.cards.map((c) => c.status),
    ["accepted", "accepted", "pending"],
  );
});
