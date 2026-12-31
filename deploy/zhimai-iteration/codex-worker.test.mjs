import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  symlink,
  readFile,
  stat,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { codingService } from "./codex-worker.mjs";
import { fingerprint } from "./dev-test.mjs";
import { createCodexService, tools } from "./mcp.mjs";
import { digestOf } from "./import-client.mjs";

const source = "export const cost = (spend, leads) => spend;\n";
const edit = { before: "=> spend;", after: "=> spend / leads;" };
async function fixture(t, review) {
  const home = await mkdtemp(join(tmpdir(), "zhimai-coding-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "repo"),
    state = join(home, "state");
  await mkdir(root);
  await mkdir(state, { mode: 0o700 });
  const file = join(root, "cost.mjs");
  await writeFile(file, source);
  const companyId = randomUUID(),
    projectId = randomUUID(),
    caseId = randomUUID();
  const job = {
    companyId,
    projectId,
    caseId,
    expectedRev: 8,
    instruction: "按线索数折算单价",
    ...(review ? { review } : {}),
  };
  const step = review?.step ?? "D02";
  const role =
    { D02: "rd_dev_", D03: "rd_qa_", D04: "rd_ops_" }[step] +
    projectId.replaceAll("-", "");
  const active = { companyId, roleKey: role, status: "active" };
  const userId = randomUUID();
  const env = {
    PAPERCLIP_URL: "https://board.example.org",
    PAPERCLIP_TOKEN: randomUUID(),
    PAPERCLIP_COMPANY_ID: companyId,
    PAPERCLIP_PROJECT_ID: projectId,
    PAPERCLIP_CODEX_OPERATOR_ID: userId,
    PAPERCLIP_CODEX_STATE: state,
    PAPERCLIP_TEST_ROOT: root,
    PAPERCLIP_CODEX_FILE: "cost.mjs",
    PAPERCLIP_CODEX_ENABLED: "1",
    HOME: home,
  };
  const f = {
    env,
    file,
    state,
    root,
    job,
    calls: [],
    now: Date.UTC(2026, 11, 31, 10),
    me: { userId, companyIds: [companyId] },
    data: {
      identities: [{ ...active, agentId: randomUUID(), ownedByCompany: true }],
      memberRoles: [{ ...active, userId }],
    },
    view: {
      caseId,
      scene: "rd_" + projectId.replaceAll("-", ""),
      skill: {
        D02: "rd-dev-implement",
        D03: "rd-qa-test",
        D04: "rd-ops-rehearse",
      }[step],
      rev: 8,
      state: "draft_pending",
      step,
      role,
      manualTransfer: false,
      history: ["D00", "D01", "G01"],
    },
    edit: async () => edit,
    review: async () => ({
      summary: "建议补充零线索用例。",
      risks: [],
      checks: [],
    }),
    loggedIn: true,
  };
  if (review) {
    const suite = "cost.test.mjs";
    await writeFile(
      join(root, suite),
      [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'import { cost } from "./cost.mjs";',
        'test("read-only",()=>assert.equal(process.permission.has("fs.write",process.cwd()),false));',
        'test("private regression details",()=>assert.equal(cost(120,6),20));',
      ].join("\n"),
    );
    env.PAPERCLIP_TEST_PROFILE = JSON.stringify({
      name: "lead-cost",
      tests: [suite],
      inputs: ["cost.mjs"],
      minimum: 2,
    });
    if (step === "D04")
      await writeFile(file, source.replace(edit.before, edit.after));
    f.view.history.push("D02");
    f.view.candidate = await fingerprint(root, env.PAPERCLIP_TEST_PROFILE);
    if (step === "D04") {
      f.view.history.push("D03", "G03");
      f.view.test = {
        candidate: f.view.candidate,
        verdict: "pass",
        passed: 2,
        failed: 0,
      };
    }
  }
  f.host = () =>
    codingService({
      env,
      now: () => f.now,
      status: async () => f.view,
      transport: async (url, options) => {
        assert.equal(
          options.headers.Authorization,
          "Bearer " + env.PAPERCLIP_TOKEN,
        );
        if (url.endsWith("/api/cli-auth/me")) return Response.json(f.me);
        assert(url.endsWith("/data/governance"));
        return Response.json({ data: f.data });
      },
      cli: {
        status: async () => ({ authenticated: f.loggedIn, version: "test" }),
        edit: async (args) => {
          f.calls.push(args);
          return f.edit();
        },
        review: async (args) => {
          f.calls.push(args);
          return f.review();
        },
      },
    });
  const host = f.host();
  f.preview = (args = job, h = host) => h("zhimai_codex_preview", args);
  f.approve = async (args = job, h = host) => {
    const p = await f.preview(args, h);
    assert(!p.error, p.error);
    env.PAPERCLIP_CODEX_APPROVAL = p.digest;
    return { ...args, digest: p.digest, approved: true };
  };
  f.run = (args, h = host) => h("zhimai_codex_run", args);
  return f;
}

test("preview checks the current identity, active roles and approved step, without sending source", async (t) => {
  const f = await fixture(t);
  const p = await f.preview();
  assert.match(p.digest, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(p).includes("=> spend"));
  for (const extra of [
    { command: "edit" },
    { file: "secret" },
    { skill: "rd-ops-release" },
    { skills: p.skills },
    { instruction: "token=sk_unauthorized" },
    { instruction: "秘密\n额外指令" },
    { projectId: randomUUID() },
  ]) {
    assert((await f.preview({ ...f.job, ...extra })).error);
  }
  for (const change of [
    { role: "rd_pm" },
    { scene: "rd_" + randomUUID().replaceAll("-", "") },
    { skill: "rd-ops-release" },
    { manualTransfer: true },
    { history: [] },
    { step: "G01" },
    { rev: 9 },
  ]) {
    const original = f.view;
    f.view = { ...original, ...change };
    assert((await f.preview()).error);
    f.view = original;
  }
  f.data.identities.push({ ...f.data.identities[0], agentId: randomUUID() });
  assert((await f.preview()).error);
  f.data.identities.pop();
  f.data.memberRoles[0].status = "paused";
  assert((await f.preview()).error);
  f.data.memberRoles[0].status = "active";
  f.me.userId = randomUUID();
  assert((await f.preview()).error);
  assert.equal(f.calls.length, 0);
});

test("the approval covers exactly the role guidance selected by the request, never source text", async (t) => {
  const f = await fixture(t);
  const first = await f.preview();
  assert.deepEqual(
    first.skills.map((s) => s.name),
    ["gstack-review"],
  );
  await writeFile(f.file, source + "// 修复接口故障，检查浏览器页面。\n");
  const second = await f.preview();
  assert.deepEqual(second.skills, first.skills);
  assert.notEqual(first.digest, second.digest);
  const job = { ...f.job, instruction: "修复线索成本接口的错误。" };
  const { digest, enabled, expiresAt, applied, ...summary } =
    await f.preview(job);
  assert.deepEqual(
    summary.skills.map((s) => s.name),
    ["architect", "tdd", "mc-systematic-debugging"],
  );
  assert.equal(digestOf(summary), digest);
  assert.notEqual(digestOf({ ...summary, skills: [] }), digest);
  const result = await f.run(await f.approve(job));
  assert(!result.error, result.error);
  assert.equal(f.calls.length, 1);
  const headers = f.calls[0].prompt
    .split("\n")
    .filter((line) => line.startsWith("岗位指引 "));
  assert.deepEqual(
    headers,
    summary.skills.map(
      (s) => `岗位指引 [${s.family}/${s.name}] ${s.instruction}`,
    ),
  );
});

test("host approval, fresh preview, login status, and matching source are all mandatory", async (t) => {
  const f = await fixture(t);
  const args = await f.approve();
  delete f.env.PAPERCLIP_CODEX_APPROVAL;
  assert((await f.run(args)).error);
  await f.approve();
  assert((await f.run(args, f.host())).error);
  f.now += 900000;
  assert((await f.run(args)).error);
  await f.approve();
  f.loggedIn = false;
  assert((await f.run(args)).error);
  f.loggedIn = true;
  await f.approve();
  await writeFile(f.file, source + "// modified");
  assert((await f.run(args)).error);
  f.env.PAPERCLIP_CODEX_ENABLED = "0";
  const disabled = f.host();
  assert((await f.run(await f.approve(f.job, disabled), disabled)).error);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await readdir(f.state), []);
});

test("refuse symlinks, credentials, tests, oversized sources and state in checkout", async (t) => {
  const f = await fixture(t);
  for (const text of [
    "const secret='test-secret-xxxxxxxx';",
    'const demo = {"password":"demo"};',
    f.env.PAPERCLIP_TOKEN,
    "x".repeat(24577),
  ]) {
    await writeFile(f.file, text);
    assert((await f.preview()).error);
  }
  await writeFile(f.file, source);
  await symlink(f.file, join(f.root, "linked.mjs"));
  await writeFile(join(f.root, "cost.test.mjs"), source);
  for (const path of ["../cost.mjs", "linked.mjs", "cost.test.mjs"]) {
    f.env.PAPERCLIP_CODEX_FILE = path;
    assert((await f.preview(f.job, f.host())).error);
  }
  f.env.PAPERCLIP_CODEX_FILE = "cost.mjs";
  f.env.PAPERCLIP_CODEX_STATE = join(f.root, "state");
  await mkdir(f.env.PAPERCLIP_CODEX_STATE, { mode: 0o700 });
  assert((await f.preview(f.job, f.host())).error);
  assert.equal(f.calls.length, 0);
});

test("never retry, leak a diagnostic, or fall back after an upstream failure", async (t) => {
  const f = await fixture(t);
  f.edit = async () => {
    throw Error("private diagnostic " + f.env.PAPERCLIP_TOKEN);
  };
  const result = await f.run(await f.approve());
  assert.match(result.error, /未重试/);
  assert(!result.error.includes(f.env.PAPERCLIP_TOKEN));
  const next = { ...f.job, instruction: "使用另一条公式计算" };
  assert.match((await f.run(await f.approve(next))).error, /上限/);
  f.now += 86400000;
  assert.match((await f.run(await f.approve())).error, /处理记录/);
  assert.equal(f.calls.length, 1);
  f.edit = async () => edit;
  const receipt = await f.run(await f.approve(next));
  assert.equal(receipt.applied, false);
  assert.equal(
    (await stat(join(f.state, receipt.artifact))).mode & 0o777,
    0o600,
  );
  assert.equal(await readFile(f.file, "utf8"), source);
  assert.equal(f.calls.length, 2);
});

test("reject ambiguous output, no-op or changed work after generation", async (t) => {
  for (const value of [
    { before: "spend", after: "amount" },
    { before: "absent", after: "value" },
    { before: "spend", after: "spend" },
    null,
  ]) {
    const f = await fixture(t);
    f.edit = async () => {
      if (!value) f.view.rev++;
      return value ?? edit;
    };
    const args = await f.approve();
    assert((await f.run(args)).error);
    assert.deepEqual(await readdir(join(f.state, args.digest)), [
      "request.json",
    ]);
    assert.equal(f.calls.length, 1);
  }
});

test("designated state directory serializes calls across MCP processes", async (t) => {
  const f = await fixture(t);
  const other = f.host(),
    begin = Promise.withResolvers(),
    finish = Promise.withResolvers();
  f.edit = async () => {
    begin.resolve();
    await finish.promise;
    return edit;
  };
  const a = await f.approve(),
    b = await f.approve(f.job, other);
  const first = f.run(a);
  await begin.promise;
  try {
    assert.match((await f.run(b, other)).error, /中断记录/);
  } finally {
    finish.resolve();
  }
  const receipt = await first;
  assert.equal(receipt.submitted, false);
  assert.equal(f.calls.length, 1);
  for (const msg of f.calls)
    assert(!msg.prompt.includes(f.env.PAPERCLIP_TOKEN));
  assert.equal(
    await readFile(join(f.state, receipt.artifact), "utf8"),
    source.replace(edit.before, edit.after),
  );
});

test("preflight only reports missing setting names without contacting the board", async (t) => {
  const f = await fixture(t);
  const host = codingService({
    env: { PAPERCLIP_TOKEN: f.env.PAPERCLIP_TOKEN },
    cli: { status: async () => ({ authenticated: false, version: "" }) },
  });
  const report = await host("zhimai_codex_status", {});
  assert(report.missing.includes("PAPERCLIP_URL"));
  assert(!report.missing.includes("PAPERCLIP_TOKEN"));
  assert(!JSON.stringify(report).includes(f.env.PAPERCLIP_TOKEN));
  assert.equal(report.enabled, false);
  assert.equal(report.dailyLimit, 1);
  assert.equal(report.fallback, false);
});

test("D03 uses real failed tests even when the advisory text claims success", async (t) => {
  const f = await fixture(t, { step: "D03" });
  for (const injection of [
    { verdict: "pass" },
    { review: { step: "D03", verdict: "pass" } },
    { review: { step: "D03", tests: { passed: 2, failed: 0 } } },
  ]) {
    assert((await f.preview({ ...f.job, ...injection })).error);
  }
  f.review = async () => ({ summary: "全部通过。", risks: [], checks: [] });
  const grant = await f.approve();
  assert.equal(f.calls.length, 0);
  const result = await f.run(grant);
  assert(!result.error, result.error);
  assert.equal(f.calls.length, 1);
  const prompt = f.calls[0].prompt,
    input = JSON.parse(prompt.split("\n").at(-1));
  assert.equal(input.step, "D03");
  assert.equal(input.source, source);
  assert(!prompt.includes("private regression details"));
  assert(!prompt.includes(f.env.PAPERCLIP_TOKEN));
  assert.deepEqual(input.tests, {
    candidate: f.view.candidate,
    suite: "lead-cost",
    total: 2,
    passed: 1,
    failed: 1,
    failedChecks: [2],
    verdict: "fail",
  });
  assert.deepEqual(result.tests, input.tests);
  assert.equal(result.testsRun, true);
  assert.equal(result.review.summary, "全部通过。");
  assert.equal(result.applied, false);
  assert.equal(result.submitted, false);
  const saved = JSON.parse(
    await readFile(join(f.state, grant.digest, "receipt.json"), "utf8"),
  );
  assert.deepEqual(saved.tests, input.tests);
  assert.equal(await readFile(f.file, "utf8"), source);
});

test("D03 rejects a changed candidate or changed tests before contacting Codex", async (t) => {
  const f = await fixture(t, { step: "D03" });
  const grant = await f.approve();
  const current = f.view.candidate;
  f.view.candidate = "0".repeat(64);
  assert((await f.run(grant)).error);
  f.view.candidate = current;
  const next = await f.approve();
  await writeFile(join(f.root, "cost.test.mjs"), "// tests changed");
  assert((await f.run(next)).error);
  assert((await f.preview()).error);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await readdir(f.state), []);
});

const ops = {
  step: "D04",
  environment: "staging",
  artifact: "a".repeat(64),
  rollback: "恢复到上一版模拟制品。",
};
test("D04 requires G03 and passing evidence for the same tested candidate", async (t) => {
  const f = await fixture(t, ops);
  const original = f.view,
    record = original.test;
  for (const invalid of [
    { history: original.history.filter((s) => s !== "G03") },
    { test: undefined },
    { test: { ...record, verdict: "fail" } },
    { test: { ...record, failed: 1 } },
    { test: { ...record, passed: 0 } },
    { test: { ...record, candidate: "0".repeat(64) } },
  ]) {
    f.view = { ...original, ...invalid };
    assert((await f.preview()).error);
  }
  f.view = original;
  const grant = await f.approve();
  f.view = { ...original, test: undefined };
  assert((await f.run(grant)).error);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await readdir(f.state), []);
});

test("D04 binds artifact, environment and rollback to the original approval", async (t) => {
  const f = await fixture(t, ops);
  for (const invalid of [
    { artifact: "x" },
    { command: "forbidden" },
    { approved: true },
  ]) {
    assert(
      (await f.preview({ ...f.job, review: { ...ops, ...invalid } })).error,
    );
  }
  for (const change of [
    { artifact: "b".repeat(64) },
    { environment: "production" },
    { rollback: "改为其他回滚方式。" },
  ]) {
    const grant = await f.approve();
    assert((await f.run({ ...grant, review: { ...ops, ...change } })).error);
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await readdir(f.state), []);
  const result = await f.run(await f.approve());
  assert(!result.error, result.error);
  assert.equal(result.testsRun, false);
  assert.equal(result.applied, false);
  assert.equal(result.submitted, false);
  assert.equal(result.releaseArtifact, ops.artifact);
  assert.equal(f.calls.length, 1);
  const input = JSON.parse(f.calls[0].prompt.split("\n").at(-1));
  assert.deepEqual(input, {
    ...ops,
    instruction: f.job.instruction,
    tests: f.view.test,
  });
});

test("remote Codex service denies every non-Codex tool even if host writes and decisions were enabled", async (t) => {
  const f = await fixture(t);
  let requests = 0;
  const runner = createCodexService({
    env: {
      ...f.env,
      PAPERCLIP_ENABLE_WRITES: "1",
      PAPERCLIP_ENABLE_DECISIONS: "1",
    },
    transport: async () => {
      requests++;
      throw Error("offline only");
    },
  });
  const allowed = [
    "zhimai_codex_preview",
    "zhimai_codex_run",
    "zhimai_codex_status",
  ];
  assert.deepEqual(runner.tools.map((tool) => tool.name).sort(), allowed);
  const report = await runner.invoke("zhimai_codex_status", {});
  assert.equal(report.productionWrite, false);
  assert.equal(report.fallback, false);
  const apply = {
    companyId: f.job.companyId,
    projectId: f.job.projectId,
    digest: "a".repeat(64),
    approved: true,
  };
  const blocked = tools
    .map((tool) => tool.name)
    .filter((name) => !allowed.includes(name));
  assert(blocked.includes("zhimai_dev_apply"));
  for (const name of [...blocked, "zhimai_codex_release"]) {
    const result = await runner.invoke(name, apply);
    assert.match(result.error, /执行机不提供/, name);
  }
  assert.equal(requests, 0);
  assert.deepEqual(await readdir(f.state), []);
});
