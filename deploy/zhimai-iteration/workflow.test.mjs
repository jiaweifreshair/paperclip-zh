import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileProject, team } from "./workflow.mjs";

function fixture() {
  return {
    projectId: randomUUID(),
    workspaceId: randomUUID(),
    agents: Object.fromEntries(
      team.roleBindings.map((b) => [b.role, randomUUID()]),
    ),
  };
}

test("one scene and five distinct role keys per project, stable on repeat", () => {
  const inputs = fixture(),
    a = compileProject(inputs),
    b = compileProject({ ...inputs, projectId: randomUUID() });
  assert.deepEqual(a, compileProject(inputs));
  assert.notEqual(a.pack.plans[0].scene, b.pack.plans[0].scene);
  assert.equal(a.pack.plans.length, 1);
  assert.equal(Object.keys(a.roles).length, 5);
  assert.ok(Object.keys(a.roles).every((k) => !Object.hasOwn(b.roles, k)));
  assert.ok(
    a.bindings.every((b) => b.requestedOwner === "Justin" && !("userId" in b)),
  );
});
test("no unassigned roles, duplicate agent or malformed project", () => {
  const x = fixture();
  assert.throws(() => compileProject({ ...x, agents: {} }));
  assert.throws(() =>
    compileProject({ ...x, agents: { ...x.agents, rd_qa: x.agents.rd_dev } }),
  );
  assert.throws(() => compileProject({ ...x, projectId: "unconfirmed" }));
});
test("routine is manual, paused and assigned to this project's PM", () => {
  const x = fixture(),
    { routine, scan } = compileProject(x);
  assert.equal(team.trigger, "manual");
  assert.equal(routine.status, "paused");
  assert.equal(routine.assigneeAgentId, x.agents.rd_pm);
  assert.equal(routine.projectId, x.projectId);
  assert.equal(scan.mode, "preview");
  assert.deepEqual(scan.workspaceIds, [x.workspaceId]);
  assert.deepEqual(scan.projectIds, [x.projectId]);
});
test("all seven draft skills agree with the project directories and bindings", () => {
  const { scan, pack, bindings } = compileProject(fixture());
  const drafts = pack.plans[0].steps.filter((s) => s.mode === "draft");
  assert.equal(drafts.length, 7);
  assert.equal(new Set(drafts.map((s) => s.skill)).size, 7);
  for (const { role, skill } of drafts) {
    assert.deepEqual(
      bindings.filter((b) => b.skills.includes(skill)).map((b) => b.roleKey),
      [role],
    );
    assert.ok(
      scan.selection.some(
        (s) => s.path === "skills/" + skill && s.slug === skill,
      ),
    );
    const body = readFileSync(
      new URL("../../skills/" + skill + "/SKILL.md", import.meta.url),
      "utf8",
    );
    assert.ok(body.includes("name: " + skill + "\n"));
  }
});
test("QA returns to development, only an approval proceeds to release, failed acceptance returns to PM", () => {
  const { steps } = compileProject(fixture()).pack.plans[0];
  const byCode = Object.fromEntries(steps.map((s) => [s.code, s]));
  assert.deepEqual(
    steps.map((s) => s.code),
    [
      "D00",
      "D01",
      "G01",
      "D02",
      "D03",
      "G03",
      "D04",
      "G04",
      "RELEASE",
      "G_RELEASE",
      "D05",
      "G05",
    ],
  );
  assert.equal(byCode.G03.branches["退回"], "D02");
  assert.equal(byCode.G04.mode, "gate");
  assert.equal(byCode.G04.options[0], "批准发布");
  assert.equal(byCode.G04.branches["退回"], "D04");
  assert.equal(byCode.G_RELEASE.branches["异常转人工"], "$manual");
  assert.equal(byCode.G05.branches["重新分析"], "D01");
  for (const gate of steps.filter((s) => s.mode === "gate")) {
    assert.ok(
      gate.options.slice(1).every((o) => Object.hasOwn(gate.branches, o)),
    );
    assert.ok(!Object.values(gate.branches).includes("RELEASE"));
  }
});
