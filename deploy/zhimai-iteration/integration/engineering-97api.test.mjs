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
import { createEngineeringService, createService } from "../mcp.mjs";
import { fixture } from "./worker.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const endpoint = "https://www.97api.com/v1/chat/completions";
const model = "gpt-6.3-astra";
const initial = "export const cost = (spend, leads) => spend;\n";
const fixed = "export const cost = (spend, leads) => spend / leads;\n";
const ops = {
  step: "D04",
  artifact: hash("simulated-build:" + fixed),
  environment: "staging",
  rollback: "恢复上次模拟发布的制品。",
};
const qa = { step: "D03" };

function checkProvider(value) {
  assert.equal(value.provider, "97api");
  assert.equal(value.auth, "api_key");
  assert.equal(value.model, model);
  assert.equal(value.billing, "metered");
  assert.equal(value.endpoint, endpoint);
  assert.equal(value.fallback, false);
}

test("97API mode rejects direct Codex tool names on both MCP entrypoints", async (t) => {
  const blocked = t.mock.fn(async () => {
    throw Error("Offline only");
  });
  const env = {
    PAPERCLIP_ENGINEERING_PROVIDER: "97api",
    PAPERCLIP_97API_URL: endpoint,
    PAPERCLIP_97API_MODEL: model,
    PAPERCLIP_97API_KEY: randomUUID(),
    PAPERCLIP_COMPANY_ID: randomUUID(),
    PAPERCLIP_PROJECT_ID: randomUUID(),
    PAPERCLIP_URL: "https://fixture.invalid",
    PAPERCLIP_TOKEN: randomUUID(),
    PAPERCLIP_CODEX_OPERATOR_ID: randomUUID(),
    PAPERCLIP_CODEX_ENABLED: "1",
    PAPERCLIP_CODEX_APPROVAL: hash("synthetic grant"),
  };
  const job = {
    companyId: env.PAPERCLIP_COMPANY_ID,
    projectId: env.PAPERCLIP_PROJECT_ID,
    caseId: randomUUID(),
    expectedRev: 2,
    instruction: "检查当前模拟候选版本。",
  };
  for (const factory of [createService, createEngineeringService]) {
    const { tools, invoke } = factory({
      env,
      transport: blocked,
      modelRequest: blocked,
    });
    assert(!tools.some((t) => t.name.startsWith("zhimai_codex_")));
    const status = await invoke("zhimai_engineering_status", {});
    checkProvider(status);
    assert.equal(status.enabled, false);
    assert(status.missing.includes("PAPERCLIP_ENGINEERING_OPERATOR_ID"));
    const unsupported = await invoke("zhimai_unknown", {});
    assert(unsupported.error);
    for (const [name, args] of [
      ["zhimai_codex_status", {}],
      ["zhimai_codex_preview", job],
      [
        "zhimai_codex_run",
        { ...job, digest: env.PAPERCLIP_CODEX_APPROVAL, approved: true },
      ],
    ])
      assert.deepEqual(await invoke(name, args), unsupported, name);
  }
  assert.equal(blocked.mock.callCount(), 0);
});

// Only the OpenAI-compatible HTTP response, board transport, user and issue
// host are simulated. The plugin, database, workflow and Node regression run.
test("97API engineering uses one request per stage, preserves real QA evidence and stops at G04", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => {
    throw Error("External requests are disabled");
  });
  const f = await fixture(t);
  const { env, scope } = f,
    { projectId } = scope;
  const home = await mkdtemp(join(tmpdir(), "zhimai-97api-"));
  t.after(() => rm(home, { force: true, recursive: true }));
  const root = join(home, "project"),
    state = join(home, "state");
  await mkdir(root, { mode: 0o700 });
  await mkdir(state, { mode: 0o700 });
  const source = join(root, "cost.mjs");
  await writeFile(source, initial);
  await writeFile(
    join(root, "cost.test.mjs"),
    [
      'import {test} from "node:test";',
      'import assert from "node:assert/strict";',
      'import {cost} from "./cost.mjs";',
      'test("private case title",()=>assert.equal(cost(120,6),20));',
    ].join("\n"),
  );
  Object.assign(env, {
    HOME: home,
    PAPERCLIP_TEST_ROOT: root,
    PAPERCLIP_TEST_PROFILE: JSON.stringify({
      name: "lead-cost",
      tests: ["cost.test.mjs"],
      inputs: ["cost.mjs"],
      minimum: 1,
    }),
    PAPERCLIP_ENGINEERING_OPERATOR_ID: f.memberId,
    PAPERCLIP_ENGINEERING_FILE: "cost.mjs",
    PAPERCLIP_ENGINEERING_STATE: state,
    PAPERCLIP_ENGINEERING_ENABLED: "1",
    PAPERCLIP_ENGINEERING_DAILY_LIMIT: "3",
    PAPERCLIP_ENGINEERING_PROVIDER: "97api",
    PAPERCLIP_97API_URL: endpoint,
    PAPERCLIP_97API_MODEL: model,
    PAPERCLIP_97API_KEY: randomUUID(),
  });
  const advice = {
    summary: "核对线索成本的计算范围。",
    risks: ["零线索情况未覆盖。"],
    checks: ["增加边界用例。"],
  };
  const calls = [];
  const modelRequest = async (url, init) => {
    assert.equal(String(url), endpoint);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    const headers = new Headers(init.headers);
    assert.equal(
      headers.get("authorization"),
      "Bearer " + env.PAPERCLIP_97API_KEY,
    );
    const body = JSON.parse(init.body);
    assert.equal(body.model, model);
    for (const value of [
      env.PAPERCLIP_TOKEN,
      env.PAPERCLIP_97API_KEY,
      scope.companyId,
      scope.projectId,
      home,
      "private case title",
    ]) {
      assert(!init.body.includes(value));
    }
    assert.deepEqual(
      body.messages.map((m) => m.role),
      ["developer", "user"],
    );
    assert.equal(body.tools, undefined);
    const content = body.messages[1].content;
    const input = JSON.parse(content.trim().split("\n").at(-1));
    const step = input.step ?? "D02";
    calls.push({ step, input, content });
    assert.equal(body.max_tokens, step === "D02" ? 2048 : 1024);
    const reply =
      step === "D02"
        ? { before: "=> spend;", after: "=> spend / leads;" }
        : advice;
    return Response.json({
      id: "mock-" + step,
      object: "chat.completion",
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: JSON.stringify(reply) },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
    });
  };
  const { invoke } = createService({ ...f, modelRequest });
  async function call(tool, args) {
    const result = await invoke("zhimai_" + tool, args);
    assert(!result.error, tool + ": " + result.error);
    assert(!JSON.stringify(result).includes(env.PAPERCLIP_97API_KEY));
    return result;
  }
  const status = await call("engineering_status", {});
  checkProvider(status);
  assert.equal(status.configurationOnly, true);
  assert.deepEqual(status.missing, []);
  assert.equal(status.dailyLimit, 3);
  const remote = createEngineeringService({ ...f, modelRequest });
  assert.deepEqual(remote.tools.map((tool) => tool.name).sort(), [
    "zhimai_engineering_preview",
    "zhimai_engineering_run",
    "zhimai_engineering_status",
  ]);
  for (const tool of ["zhimai_dev_apply", "zhimai_create"]) {
    assert((await remote.invoke(tool, { approved: true })).error);
  }
  assert.equal(calls.length, 0);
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
  function job(review) {
    return {
      ...scope,
      caseId: view.caseId,
      expectedRev: view.rev,
      instruction: "核对单条线索成本接口，按总消耗除以有效线索数计算。",
      ...(review ? { review } : {}),
    };
  }
  async function blocked(review) {
    assert((await invoke("zhimai_engineering_preview", job(review))).error);
  }
  async function stage(review) {
    const step = review?.step ?? "D02";
    assert.equal(view.step, step);
    const args = job(review);
    const count = calls.length;
    const plan = await call("engineering_preview", args);
    checkProvider(plan);
    assert.equal(plan.agentId, f.wakeups.at(-1));
    assert.equal(plan.operator, f.memberId);
    assert.equal(plan.step, step);
    assert.deepEqual(
      plan.skills.map((s) => s.name),
      {
        D02: ["architect", "gstack-review"],
        D03: ["gstack-qa-only", "blast-radius"],
        D04: ["gstack-careful", "gstack-canary", "blast-radius"],
      }[step],
    );
    const grant = { ...args, digest: plan.digest, approved: true };
    // Neither a tool flag nor the previous stage's host approval is sufficient.
    assert((await invoke("zhimai_engineering_run", grant)).error);
    assert.equal(calls.length, count);
    env.PAPERCLIP_ENGINEERING_APPROVAL = plan.digest;
    assert.equal((await call("engineering_preview", args)).digest, plan.digest);
    // Even a live, approved API request cannot be dispatched via a CLI name
    // or have its single-use grant consumed by that invalid dispatch.
    assert((await invoke("zhimai_codex_run", grant)).error);
    assert.equal(calls.length, count);
    const result = await call("engineering_run", grant);
    assert.equal(result.model, model);
    assert.equal(result.provider, "97api");
    assert.deepEqual(result.usage, {
      inputTokens: 100,
      outputTokens: 30,
      totalTokens: 130,
    });
    const receipt = await readFile(
      join(state, plan.digest, "receipt.json"),
      "utf8",
    );
    assert(!receipt.includes(env.PAPERCLIP_97API_KEY));
    assert.deepEqual(JSON.parse(receipt).usage, result.usage);
    assert.equal(result.step, step);
    assert.equal(result.testsRun, step === "D03");
    assert.equal(result.submitted, false);
    assert.equal(result.applied, false);
    assert.equal(calls.length, count + 1);
    assert.equal(calls.at(-1).step, step);
    assert.equal(calls.at(-1).input.instruction, args.instruction);
    const { content, input } = calls.at(-1);
    const lines = content.split("\n");
    assert.deepEqual(
      lines.filter((line) => line.startsWith("岗位指引 ")),
      plan.skills.map(
        (s) => `岗位指引 [${s.family}/${s.name}] ${s.instruction}`,
      ),
    );
    if (step === "D03") {
      assert.equal(hash(content), result.promptSha256);
      // The only dynamic part after approval is the real QA evidence.
      lines[lines.length - 1] = JSON.stringify({
        ...input,
        tests: { candidate: plan.candidate },
      });
      assert.equal(hash(lines.join("\n")), plan.promptTemplateSha256);
    } else {
      assert.equal(hash(content), plan.promptSha256);
    }
    const current = await call("dev_status", { ...scope, caseId: view.caseId });
    assert.equal(current.rev, view.rev);
    assert.equal(current.step, step);
    assert((await invoke("zhimai_engineering_run", grant)).error);
    assert.equal(calls.length, count + 1);
    const artifact = await readFile(join(state, result.artifact), "utf8");
    if (review) {
      assert.deepEqual(result.review, advice);
      assert.deepEqual(JSON.parse(artifact), advice);
    } else {
      assert.equal(artifact, fixed);
      assert.equal(result.original, hash(initial));
      assert.equal(result.candidateSha256, hash(fixed));
    }
    return result;
  }

  await advance("start", {
    requestId: randomUUID(),
    title: "修复线索成本",
    objective: "算出每条线索的平均成本",
    acceptance: "模拟消耗一百二十元获得六条线索，应返回二十元。",
  });
  await blocked();
  await advance("draft", { step: "D00", evidence: "单价显示为广告总消耗。" });
  await advance("draft", {
    step: "D01",
    evidence: "仅校验有效线索数大于零的样例。",
  });
  await blocked();
  await advance("confirm", {
    step: "G01",
    decision: "通过",
    evidence: "模拟确认需求与验收范围。",
  });
  const red = await call("dev_test", { projectId });
  assert.equal(red.verdict, "fail");
  assert.equal(red.failed, 1);
  await blocked(qa);
  const dev = await stage();
  assert.equal(calls[0].input.source, initial);
  assert.equal(await readFile(source, "utf8"), initial);
  // Simulate a reviewer adopting only the exact expected fixture change.
  await copyFile(join(state, dev.artifact), source);
  const green = await call("dev_test", { projectId });
  assert.equal(green.verdict, "pass");
  const { candidate } = green;
  assert.notEqual(candidate, red.candidate);
  await advance("develop", {
    candidate,
    evidence: "已逐行核对模拟变更并复测。",
  });
  await blocked();
  await blocked(ops);
  const qaResult = await stage(qa);
  assert.equal(calls[1].input.source, fixed);
  for (const proof of [qaResult.tests, calls[1].input.tests]) {
    assert.equal(proof.candidate, candidate);
    assert.equal(proof.verdict, "pass");
    assert.equal(proof.passed, 1);
    assert.equal(proof.failed, 0);
  }
  await advance("test", { candidate });
  assert.equal(view.step, "G03");
  await blocked(ops);
  await advance("confirm", {
    step: "G03",
    decision: "通过",
    evidence: "独立测试通过，只允许预检。",
  });
  const preflight = await stage(ops);
  assert.equal(preflight.releaseArtifact, ops.artifact);
  const input = calls[2].input;
  assert(!Object.hasOwn(input, "source"));
  assert.equal(input.tests.candidate, candidate);
  assert.equal(input.tests.verdict, "pass");
  for (const [key, value] of Object.entries(ops))
    assert.equal(input[key], value);
  const extra = { ...job(ops), instruction: "再次核对回退计划。" };
  const { digest } = await call("engineering_preview", extra);
  env.PAPERCLIP_ENGINEERING_APPROVAL = digest;
  const denied = await invoke("zhimai_engineering_run", {
    ...extra,
    digest,
    approved: true,
  });
  assert.match(denied.error, /上限/);
  await advance("preflight", {
    candidate,
    artifact: ops.artifact,
    environment: ops.environment,
    rollback: ops.rollback,
    evidence: "模拟预检完成，等待人工批准。",
  });
  assert.equal(view.step, "G04");
  assert.equal(view.artifact, ops.artifact);
  assert.equal(view.accepted, false);
  for (const review of [undefined, qa, ops]) await blocked(review);
  assert.equal(f.issues.size, 1);
  assert.deepEqual(
    f.cards.map((c) => c.status),
    ["accepted", "accepted", "pending"],
  );
  assert.deepEqual(
    calls.map((c) => c.step),
    ["D02", "D03", "D04"],
  );
  assert.equal(network.mock.callCount(), 0);
});
