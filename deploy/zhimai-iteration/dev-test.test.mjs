import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fingerprint, runLocalTests } from "./dev-test.mjs";

// Use a tiny checkout, not the enclosing test runner's own tree.
const entry = "deploy/zhimai-iteration/blueprint.test.mjs";
const skill = "skills/rd-qa-test/SKILL.md";
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "zhimai-qa-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of [
    entry,
    skill,
    "deploy/zhimai-iteration/blueprint.mjs",
    "deploy/zhimai-iteration/mcp.mjs",
    "deploy/validate-org-flow-pack.mjs",
    "ui/src/lib/zip.ts",
    "packages/shared/src/portability-zip.ts",
    "skills/paperclip-zh-configure/references/example.json",
  ]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), "");
  }
  return root;
}
const sample = (last) =>
  [
    'import { test } from "node:test";',
    'import { writeFileSync } from "node:fs";',
    'import assert from "node:assert/strict";',
    'for (let i = 1; i <= 5; i++) test("ok" + i, () => {});',
    last,
  ].join("\n");

test("fixed suite binds test results to the same source and skill inputs", async (t) => {
  const root = await fixture(t);
  const path = join(root, entry);
  await writeFile(
    path,
    sample('test("regression", () => assert.fail("private diagnostic"));'),
  );
  const red = await runLocalTests(root);
  assert.match(red.candidate, /^[a-f0-9]{64}$/);
  assert.deepEqual(red, {
    suite: "iteration-blueprint",
    candidate: await fingerprint(root),
    verdict: "fail",
    failedChecks: [6],
    passed: 5,
    failed: 1,
    total: 6,
  });
  await writeFile(
    path,
    sample(
      'test("fixed", () => { assert.equal(process.env.PAPERCLIP_TOKEN, undefined); assert.equal(process.env.HOME, undefined); });',
    ),
  );
  const green = await runLocalTests(root);
  assert.deepEqual(green, {
    ...red,
    candidate: await fingerprint(root),
    verdict: "pass",
    failedChecks: [],
    passed: 6,
    failed: 0,
  });
  assert.notEqual(green.candidate, red.candidate);
  await writeFile(join(root, skill), "new input");
  assert.notEqual(green.candidate, await fingerprint(root));
});

test("missing, skipped and changing inputs cannot certify a candidate", async (t) => {
  await assert.rejects(runLocalTests("."));
  const root = await fixture(t);
  await assert.rejects(runLocalTests(root), /未完整执行/);
  await writeFile(join(root, entry), sample('test.skip("later", () => {});'));
  await assert.rejects(runLocalTests(root), /未完整执行/);
  await writeFile(
    join(root, entry),
    sample('test("edit", () => writeFileSync("' + skill + '", "changed"));'),
  );
  await assert.rejects(runLocalTests(root), /候选版本已变化/);
});

test("a host-selected project suite binds the named test, source and minimum to the same review", async (t) => {
  const root = await fixture(t);
  const file = "src/lead.mjs",
    testFile = "test/lead.test.mjs";
  await mkdir(join(root, "src"));
  await mkdir(join(root, "test"));
  const source = join(root, file);
  await writeFile(source, "export const cost=(spend, leads)=>spend;");
  const profile = {
    name: "lead-cost",
    tests: [testFile],
    inputs: [file],
    minimum: 1,
  };
  const run = () => runLocalTests(root, JSON.stringify(profile));
  await writeFile(join(root, testFile), "");
  await assert.rejects(run, /未完整/);
  await writeFile(
    join(root, testFile),
    'import {test} from "node:test"; import assert from "node:assert/strict"; import {cost} from "../src/lead.mjs"; test("lead cost",()=>assert.equal(cost(120,6),20));',
  );
  const red = await run();
  assert.equal(red.suite, "lead-cost");
  assert.deepEqual(red.failedChecks, [1]);
  await writeFile(source, "export const cost=(spend, leads)=>spend/leads;");
  const green = await run();
  assert.notEqual(red.candidate, green.candidate);
  assert.equal(green.verdict, "pass");
  profile.minimum = 2;
  assert.notEqual(
    green.candidate,
    await fingerprint(root, JSON.stringify(profile)),
  );
  await assert.rejects(run, /未完整/);
  for (const override of [
    { command: "never" },
    { tests: ["../outside.test.mjs"] },
    { inputs: [".env"] },
    { name: "iteration-blueprint" },
    { tests: ["--other.test.js"] },
  ]) {
    await assert.rejects(
      runLocalTests(root, JSON.stringify({ ...profile, ...override })),
      /清单/,
    );
  }
});

test("the reviewed candidate binds manual skills, their license and the skill selector", async t => {
  const root = await fixture(t);
  for (const name of [
    "skills/architect/SKILL.md",
    "deploy/zhimai-iteration/pstack/manifest.json",
    "deploy/zhimai-iteration/pstack/LICENSE",
    "packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs",
  ]) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "v1");
    const before = await fingerprint(root);
    await writeFile(path, "v2");
    assert.notEqual(await fingerprint(root), before, name);
  }
});
