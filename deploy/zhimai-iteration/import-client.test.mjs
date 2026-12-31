import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createService } from "./mcp.mjs";
import { blueprint } from "./blueprint.mjs";
import { importIteration } from "./import-client.mjs";

// Model the board's inline preview, synchronous import receipt and read-back APIs.
// The fixture never uses the network or writes any credentials to disk.
function board({ full = false, reuse = false, request } = {}) {
  const companyId = randomUUID(),
    token = "test-" + randomUUID();
  const url = "https://board.invalid";
  const files = {
    "COMPANY.md": "# Team",
    ".paperclip.yaml": "schemaVersion: 7",
  };
  const rendered = request && blueprint(request);
  const skills = (
    rendered?.plan.skills ?? ["shared-pm", "feedback", "ops-release"]
  ).map((slug) => {
    const path = "skills/" + slug + "/SKILL.md";
    files[path] = "---\nname: " + slug + "\n---\n# Demo\n";
    return {
      key: slug,
      slug,
      name: slug,
      path,
      sourceType: "catalog",
      sourceLocator: null,
      sourceRef: null,
      fileInventory: [{ path: "SKILL.md", kind: "skill" }],
    };
  });
  const agents = full
    ? ["pm", "dev", "biz", "qa", "ops"].map((role, i) => {
        const slug = "sprint-" + role,
          path = "agents/" + slug + "/AGENTS.md";
        files[path] = "# " + role;
        return {
          slug,
          path,
          name: "研发·" + role,
          skills: [skills[i % skills.length].slug],
          adapterType: "process",
          adapterConfig: {},
          permissions: {},
          permissionGrants: [],
          budgetMonthlyCents: 0,
          runtimeConfig: {
            heartbeat: { enabled: false, wakeOnAssignment: false },
          },
        };
      })
    : [];
  const projects = full
    ? [
        {
          slug: "sprint",
          name: "智脉开发",
          path: "projects/sprint/PROJECT.md",
          leadAgentSlug: "sprint-pm",
          workspaces: [],
        },
      ]
    : [];
  const issues = full
    ? [
        {
          slug: "sprint-first",
          title: "需求",
          path: "projects/sprint/tasks/sprint-first/TASK.md",
          assigneeAgentSlug: "sprint-pm",
          projectSlug: "sprint",
          recurring: true,
          status: "paused",
          routine: { triggers: [] },
        },
      ]
    : [];
  if (full) {
    files[projects[0].path] = "# project";
    files[issues[0].path] = "# task";
  }
  const source = rendered?.source ?? {
    type: "inline",
    rootPath: "sprint",
    files,
    expectedFileCount: Object.keys(files).length,
  };
  const options = { companyId, url, token, source };
  const manifest = { agents, projects, issues, skills, envInputs: [] };
  const create = (r) => ({
    slug: r.slug,
    action: "create",
    plannedName: r.name,
  });
  const preview = {
    targetCompanyId: companyId,
    targetCompanyName: "智脉",
    files: source.files,
    manifest,
    include: {
      company: false,
      agents: full,
      projects: full,
      issues: full,
      skills: true,
    },
    collisionStrategy: "skip",
    selectedAgentSlugs: agents.map((a) => a.slug),
    warnings: [],
    errors: [],
    envInputs: [],
    plan: {
      companyAction: "none",
      agentPlans: agents.map(create),
      projectPlans: projects.map(create),
      issuePlans: issues.map((t) => ({
        slug: t.slug,
        action: "create",
        plannedTitle: t.title,
      })),
    },
  };
  const calls = [],
    list = { agents: [], projects: [], routines: [], skills: [] };
  const bindings = new Map(),
    docs = new Map();
  function addSkill(s) {
    const row = {
      companyId,
      id: randomUUID(),
      slug: s.slug,
      key: "company/" + companyId + "/" + s.slug,
      fileInventory: s.fileInventory,
      currentVersionId: randomUUID(),
    };
    list.skills.push(row);
    docs.set(row.id, {
      skillId: row.id,
      versionId: row.currentVersionId,
      path: "SKILL.md",
      content: source.files[s.path],
    });
    return row;
  }
  if (reuse) addSkill(skills[0]);
  const key = (slug) => list.skills.find((s) => s.slug === slug).key;
  function createReceipt() {
    const result = {
      company: { id: companyId, action: "unchanged" },
      envInputs: [],
      warnings: [],
      agents: [],
      projects: [],
      routines: [],
      skills: [],
    };
    for (const s of skills) {
      const existing = list.skills.find((x) => x.slug === s.slug);
      const row = existing ?? addSkill(s);
      if (existing)
        result.warnings.push(
          "Skipped skill " +
            s.slug +
            "; existing skill " +
            s.slug +
            " was kept.",
        );
      result.skills.push({
        originalSlug: s.slug,
        slug: s.slug,
        id: row.id,
        key: row.key,
        action: existing ? "skipped" : "created",
      });
    }
    for (const [name, rows] of [
      ["agents", agents],
      ["projects", projects],
      ["routines", issues],
    ]) {
      for (const x of rows) {
        const row = {
          companyId,
          id: randomUUID(),
          name: x.name,
          title: x.title,
          status: "paused",
        };
        if (name === "agents")
          bindings.set(row.id, {
            supported: false,
            desiredSkills: x.skills.map(key),
          });
        if (name === "routines")
          Object.assign(row, {
            triggers: [],
            projectId: list.projects[0].id,
            assigneeAgentId: list.agents[0].id,
          });
        list[name].push(row);
        result[name].push({ id: row.id, slug: x.slug, action: "created" });
      }
    }
    return result;
  }
  const state = { preview, options, list, docs, bindings, calls };
  async function mock(target, init) {
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer " + token);
    const request = new URL(target);
    assert.equal(request.origin, url);
    const path = request.pathname;
    calls.push(path);
    if (
      path === "/api/companies/import/preview" ||
      path === "/api/companies/import"
    ) {
      assert.equal(init.method, "POST");
      const body = JSON.parse(init.body);
      assert.equal(body.collisionStrategy, "skip");
      assert.deepEqual(body.include, preview.include);
      assert.deepEqual(body.target, { mode: "existing_company", companyId });
      assert.deepEqual(body.source, source);
      if (path.endsWith("/preview"))
        return Response.json({
          ...preview,
          manifest: { ...manifest, generatedAt: randomUUID() },
        });
      assert.equal(body.pauseAutomations, true);
      const receipt = createReceipt();
      state.after?.(receipt);
      return Response.json(receipt);
    }
    assert.equal(init.method, "GET");
    if (path.startsWith("/api/agents/")) {
      assert.equal(request.searchParams.get("companyId"), companyId);
      return Response.json(bindings.get(path.split("/")[3]));
    }
    assert(path.startsWith("/api/companies/" + companyId + "/"));
    if (path.endsWith("/files")) {
      assert.equal(request.searchParams.get("path"), "SKILL.md");
      return Response.json(docs.get(path.split("/").at(-2)));
    }
    return Response.json(list[path.split("/").at(-1)]);
  }
  state.transport = mock;
  state.run = (overrides) =>
    importIteration({ ...options, ...overrides }, mock);
  state.apply = (expectedDigest) => state.run({ apply: true, expectedDigest });
  state.writes = () =>
    calls.filter((x) => x === "/api/companies/import").length;
  return state;
}

test("skills only, default preview, re-preview, unchanged shared content reused by ID", async () => {
  const b = board({ reuse: true }),
    before = b.list.skills[0];
  const p = await b.run();
  assert.equal(p.mode, "preview");
  assert.equal(p.kind, "skills");
  assert.equal(b.writes(), 0);
  assert.equal(p.plan.skills[0].action, "reuse");
  const result = await b.apply(p.digest);
  assert.equal(result.mode, "applied");
  assert.equal(result.verified.skills[before.slug], before.id);
  assert.equal(result.verified.skillKeys[before.slug], before.key);
  assert.equal(Object.keys(result.verified.skills).length, 3);
  assert.deepEqual(result.verified.agents, {});
  assert.equal(b.writes(), 1);
  assert.equal(b.calls.filter((p) => p.endsWith("/preview")).length, 2);
  assert(!JSON.stringify(result).includes(b.options.token));
});

test("full package reads back paused resources and configured skills without claiming runtime support", async () => {
  const b = board({ full: true, reuse: true }),
    p = await b.run(),
    result = await b.apply(p.digest);
  assert.equal(result.kind, "full");
  assert.equal(Object.keys(result.verified.agents).length, 5);
  assert.equal(result.verified.agents["sprint-pm"], b.list.agents[0].id);
  assert.equal(result.verified.runtimeSupport["sprint-pm"], false);
  assert.equal(result.verified.projects.sprint, b.list.projects[0].id);
  assert.equal(result.verified.routines["sprint-first"], b.list.routines[0].id);
  assert.equal(b.writes(), 1);
  await assert.rejects(b.run(), /already in use/);
});

test("foreign origin, missing approval, extra file and source truncation rejected before the network", async () => {
  const b = board();
  for (const input of [
    { url: "http://example.net" },
    { url: "https://user:pass@example.net" },
    { url: "https://example.net/x" },
    { companyId: "name" },
    { token: " " },
    { apply: "yes" },
    { apply: true },
    { source: { type: "github" } },
    { source: { ...b.options.source, expectedFileCount: 0 } },
  ]) {
    await assert.rejects(b.run(input));
  }
  const source = structuredClone(b.options.source);
  source.files["../foreign"] = "x";
  source.expectedFileCount++;
  await assert.rejects(b.run({ source }));
  assert.equal(b.calls.length, 0);
});

test("approval is bound to the exact package and current server plan", async () => {
  for (const change of [
    (b) => {
      b.preview.files["COMPANY.md"] += "changed";
    },
    (b) => {
      b.preview.targetCompanyName = "new";
    },
    (b) => {
      b.list.skills[0].currentVersionId = randomUUID();
    },
    (b) => {
      b.preview.manifest.skills[0].description = "changed";
    },
  ]) {
    const b = board({ reuse: true }),
      p = await b.run();
    change(b);
    await assert.rejects(b.apply(p.digest));
    assert.equal(b.writes(), 0);
  }
});

test("stop on warnings, cross-company responses, duplicate role, active automation or incomplete bindings", async () => {
  for (const change of [
    (b) => b.preview.errors.push("error"),
    (b) => b.preview.warnings.push("warning"),
    (b) => {
      b.preview.targetCompanyId = randomUUID();
    },
    (b) => {
      b.preview.plan.companyAction = "update";
    },
    (b) => {
      b.preview.plan.agentPlans[0].action = "skip";
    },
    (b) =>
      b.list.agents.push({
        companyId: b.options.companyId,
        id: randomUUID(),
        name: "研发·pm",
      }),
    (b) => {
      b.list.skills[0].companyId = randomUUID();
    },
    (b) => {
      b.preview.manifest.agents[0].permissions = { owner: true };
    },
    (b) => {
      b.preview.manifest.issues[0].routine.triggers = [{}];
    },
    (b) => {
      b.preview.manifest.agents[0].skills = ["unknown"];
    },
    (b) => {
      b.preview.manifest.agents[0].runtimeConfig.heartbeat.enabled = true;
    },
  ]) {
    const b = board({ full: true, reuse: true });
    change(b);
    await assert.rejects(b.run());
    assert.equal(b.writes(), 0);
  }
});

test("same slug is insufficient if content, file inventory or identity is different", async () => {
  for (const change of [
    (b) => {
      b.docs.get(b.list.skills[0].id).content += " ";
    },
    (b) => b.list.skills.push({ ...b.list.skills[0], id: randomUUID() }),
    (b) => {
      b.list.skills[0].fileInventory = [];
    },
    (b) => {
      b.docs.get(b.list.skills[0].id).executable = true;
    },
  ]) {
    const b = board({ reuse: true });
    change(b);
    await assert.rejects(b.run());
    assert.equal(b.writes(), 0);
  }
});

test("no retry when a write or read-back may be partial", async () => {
  for (const after of [
    (b, r) => {
      r.skills[0].action = "replaced";
    },
    (b) => {
      b.list.agents[0].status = "active";
    },
    (b) => {
      b.list.routines[0].assigneeAgentId = null;
    },
    (b) => b.bindings.clear(),
    (b) => {
      throw new Error(b.options.token);
    },
  ]) {
    const b = board({ full: true }),
      p = await b.run();
    b.after = (r) => after(b, r);
    await assert.rejects(
      b.apply(p.digest),
      (err) =>
        err.message.includes("Do not retry") &&
        !err.message.includes(b.options.token),
    );
    assert.equal(b.writes(), 1);
  }
});

test("board messages and transport errors cannot echo credentials", async () => {
  const b = board();
  for (const send of [
    async () => Response.json({ message: b.options.token }, { status: 403 }),
    async () => {
      throw new Error(b.options.token);
    },
  ]) {
    await assert.rejects(
      importIteration(b.options, send),
      (err) => !err.message.includes(b.options.token),
    );
  }
});

test("MCP preview, consent, verified creation and one-use confirmation on a real skills package", async () => {
  const request = { mode: "skills" },
    b = board({ request });
  const { companyId, token, url } = b.options;
  const env = {
    PAPERCLIP_COMPANY_ID: companyId,
    PAPERCLIP_URL: url,
    PAPERCLIP_TOKEN: token,
    PAPERCLIP_ENABLE_WRITES: "1",
  };
  const { invoke } = createService({ env, transport: b.transport });
  const p = await invoke("zhimai_preview", { companyId, request });
  assert.equal(p.plan.skills.length, 87);
  const confirmation = { companyId, digest: p.digest, approved: true };
  for (const args of [
    { ...confirmation, approved: false },
    { ...confirmation, companyId: randomUUID() },
    { ...confirmation, digest: "a".repeat(64) },
    { ...confirmation, token },
  ]) {
    assert.ok((await invoke("zhimai_create", args)).error);
  }
  assert.ok((await invoke("zhimai_assign", confirmation)).error);
  assert.equal(b.writes(), 0);
  const receipt = await invoke("zhimai_create", confirmation);
  assert.equal(receipt.mode, "applied");
  assert.equal(Object.keys(receipt.verified.skills).length, 87);
  assert(!JSON.stringify([p, receipt]).includes(token));
  assert.ok((await invoke("zhimai_create", confirmation)).error);
  assert.equal(b.writes(), 1);
});
test("MCP write flag, preview expiry and changed content prevent execution", async () => {
  const request = { mode: "optional", skills: ["mc-gemini-api-dev"] };
  for (const scenario of ["expiry", "changed", "readonly"]) {
    const b = board({ request }),
      { url, companyId, token } = b.options;
    let clock = 0;
    const env = {
      PAPERCLIP_COMPANY_ID: companyId,
      PAPERCLIP_URL: url,
      PAPERCLIP_TOKEN: token,
      PAPERCLIP_ENABLE_WRITES: scenario === "readonly" ? "0" : "1",
    };
    const { invoke } = createService({
      env,
      transport: b.transport,
      now: () => clock,
    });
    const p = await invoke("zhimai_preview", { companyId, request });
    assert.equal(p.mode, "preview");
    if (scenario === "expiry") clock = 900000;
    if (scenario === "changed") b.preview.targetCompanyName = "变更后";
    assert.ok(
      (
        await invoke("zhimai_create", {
          companyId,
          digest: p.digest,
          approved: true,
        })
      ).error,
    );
    assert.equal(b.writes(), 0);
  }
});
