import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import {
  blueprint,
  renderFlow,
  listSkills,
  catalogFiles,
} from "./blueprint.mjs";
import { createService } from "./mcp.mjs";
import { createZipArchive, readZipArchive } from "../../ui/src/lib/zip.ts";
import { readZipArchive as serverRead } from "../../packages/shared/src/portability-zip.ts";
import { team } from "./workflow.mjs";

const example = JSON.parse(
  readFileSync(
    new URL(
      "../../skills/paperclip-zh-configure/references/example.json",
      import.meta.url,
    ),
  ),
);
test("primary, shared, scoped and optional skills have separate scopes", () => {
  const { source, plan } = blueprint(example);
  assert.equal(listSkills().length, 103);
  assert.equal(new Set(listSkills().map((s) => s.skill)).size, 103);
  assert.equal(source.expectedFileCount, 103);
  assert.equal(plan.skills.length, 94);
  assert.equal(plan.agents.length, 5);
  assert.equal(plan.task.status, "paused");
  assert.deepEqual(plan.task.triggers, []);
  assert.ok(plan.agents.every((a) => a.skills.includes("mc-project-handoff")));
  assert.deepEqual(
    [...new Set(plan.agents.flatMap((a) => a.skills))].sort(),
    plan.skills,
  );
  for (const skill of team.optionalSkills) assert(!plan.skills.includes(skill));
  assert(!Object.keys(source.files).some((p) => p.includes("scripts/")));
});
test("zhimai_plan distinguishes same-title tasks by objective and ordered acceptance criteria", async () => {
  const { invoke } = createService({ env: {} });
  const planTask = async (request) =>
    (await invoke("zhimai_plan", { request })).plan.task;
  const base = await planTask(example);
  const changedGoal = { ...example, objective: "支持按岗位搜索" };
  const changedChecks = {
    ...example,
    acceptance: ["可按姓名搜索", "可清空筛选"],
  };
  const goal = await planTask(changedGoal);
  const checks = await planTask(changedChecks);
  assert.notDeepEqual(base, goal);
  assert.notDeepEqual(base, checks);
  assert.equal(goal.objective, changedGoal.objective);
  assert.deepEqual(checks.acceptance, changedChecks.acceptance);
  const { config } = blueprint(changedChecks);
  assert.ok(config.routine.description.includes(checks.objective));
  assert.ok(
    config.routine.description.includes("1. 可按姓名搜索\n2. 可清空筛选"),
  );
  assert.equal(await planTask({ mode: "skills" }), null);
});
test("two native readers round-trip full and incremental packages, with one copy of shared skills", async () => {
  for (const input of [example, { mode: "skills" }, { mode: "optional" }]) {
    const { source } = blueprint(input);
    const zip = createZipArchive(source.files, source.rootPath);
    for (const read of [serverRead, readZipArchive]) {
      const archive = await read(zip);
      assert.deepEqual(archive.files, source.files);
      assert.equal(archive.rootPath, source.rootPath);
    }
  }
});
test("project and role changes carry through the package, plan, scan and plugin definition", () => {
  const request = {
    ...example,
    key: "north-2",
    project: "手机端回归",
    title: "进入任务列表",
    owner: "张三",
    owners: { rd_qa: "李四" },
    extras: { rd_dev: ["mc-gemini-api-dev"] },
  };
  const ids = {
    projectId: randomUUID(),
    workspaceId: randomUUID(),
    agents: Object.fromEntries(
      team.roleBindings.map((b) => [b.role, randomUUID()]),
    ),
  };
  const { plan, source } = blueprint(request),
    flow = renderFlow(request, ids);
  assert.equal(flow.pack.plans[0].name, request.project);
  assert.equal(flow.pack.plans[0].steps.length, 12);
  assert.equal(flow.routine.assigneeAgentId, ids.agents.rd_pm);
  assert.equal(
    flow.bindings.find((b) => b.agentId === ids.agents.rd_qa).requestedOwner,
    "李四",
  );
  assert.equal(flow.scan.selection.length, 95);
  assert.deepEqual(flow.scan.selection.map((s) => s.slug).sort(), plan.skills);
  assert.equal(
    plan.agents.filter((a) => a.skills.includes("mc-gemini-api-dev")).length,
    1,
  );
  for (const agent of plan.agents) {
    const instructions = source.files["agents/" + agent.slug + "/AGENTS.md"];
    assert.match(
      instructions,
      /zhimai_flow_read.*draftContext\.selectedSkills/,
    );
    assert.match(instructions, /mc-skill-usage-router/);
  }
  assert.equal(plan.task.assignee, "north-2-pm");
  assert(!JSON.stringify(source).includes("Justin"));
  assert(!blueprint(example).plan.skills.includes("mc-gemini-api-dev"));
});
test("bad requests cannot inject files, origins, credentials, unknown skills, or schedules", () => {
  for (const p of [
    { key: "../../other" },
    { key: "skills" },
    { owner: "admin\nrole: ceo" },
    { title: "a\n---\nname: x" },
    { objective: "password=sample-value" },
    { acceptance: [] },
    { extras: { rd_qa: ["unknown"] } },
    { owners: { invalid: "X" } },
    { url: "https://other.invalid" },
    { status: "active" },
  ]) {
    assert.throws(() => blueprint({ ...example, ...p }));
  }
  assert.throws(() =>
    blueprint({ mode: "skills", skills: ["mc-aidlc-deploy"] }),
  );
  assert.throws(() =>
    blueprint({ mode: "optional", skills: ["mc-playwright"] }),
  );
});
test("offline plan always works and board tools fail closed without a management connection", async () => {
  const { invoke } = createService({
    env: {},
    transport: () => assert.fail("network used"),
  });
  assert.equal(
    (await invoke("zhimai_plan", { request: example })).plan.skills.length,
    94,
  );
  for (const name of ["preview", "create", "assign_preview", "assign"])
    assert.ok(
      (await invoke("zhimai_" + name, { companyId: randomUUID() })).error,
    );
});

test("every agent has the pinned manual playbooks while model setup stays outside the team", async () => {
  const { source, plan } = blueprint(example);
  const { invoke } = createService({ env: {} });
  const { skills } = await invoke("zhimai_skills", {});
  const manual = skills.filter((s) => s.manualOnly);
  const sourceFiles = catalogFiles();
  const manifest = JSON.parse(
    readFileSync(new URL("pstack/manifest.json", import.meta.url)),
  );
  assert.equal(manifest.skills.length, 60);
  assert.equal(manual.length, 59);
  assert(!skills.some((s) => s.skill === "setup-pstack"));
  assert.throws(() => blueprint({ mode: "skills", skills: ["setup-pstack"] }));
  assert(skills.every((entry) => entry.title && entry.title !== "Multica"));
  for (const entry of manual) {
    const name = entry.skill;
    assert.equal(entry.revision, manifest.commit);
    assert.equal(entry.roles.length, 5);
    assert(plan.agents.every((a) => a.skills.includes(name)));
    const pin = manifest.skills.find((s) => s.name === name);
    const raw = sourceFiles[name];
    assert.equal(createHash("sha256").update(raw).digest("hex"), pin.sha256);
    assert.match(raw.split("\n---\n", 1)[0], /disable-model-invocation: true/);
    const portable = source.files["skills/" + name + "/SKILL.md"];
    assert(portable.startsWith(raw));
    assert.match(portable, /Copyright \(c\) 2026 Lauren Tan/);
  }
  const single = blueprint({ mode: "skills", skills: ["poteto-mode"] });
  assert.deepEqual(single.plan.skills, ["poteto-mode"]);
  assert.equal(single.plan.agents.length, 0);
  assert.equal(single.source.expectedFileCount, 2);
  for (const { step, role, methods } of team.stages) {
    const agent = plan.agents.find((a) => a.roleKey === role);
    for (const method of methods)
      assert(agent.skills.includes(method), step + " " + method);
  }
});
