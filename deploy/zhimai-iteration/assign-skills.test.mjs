import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assignSkills } from "./assign-skills.mjs";

function fixture() {
  const url = "https://board.invalid",
    token = "fixture-only",
    companyId = randomUUID();
  const agents = Array.from({ length: 5 }, () => ({
    companyId,
    id: randomUUID(),
    adapterType: "local_test",
    status: "paused",
  }));
  const skills = ["rd-role", "mc-item", "kept"].map((slug) => ({
    id: randomUUID(),
    companyId,
    key: "company/" + companyId + "/" + slug,
    slug,
    currentVersionId: randomUUID(),
    compatibility: "compatible",
    trustLevel: "markdown_only",
    fileInventory: [{ path: "SKILL.md", kind: "skill" }],
  }));
  const bindings = agents.map((a) => ({
    agentId: a.id,
    skills: ["mc-item", "rd-role"],
  }));
  const snapshots = agents.map((agent, i) => {
    const mode = i % 2 ? "persistent" : "ephemeral",
      pin = randomUUID();
    const entries = skills.map((s, j) => ({
      key: s.key,
      desired: j !== 1,
      managed: j !== 1 || mode === "ephemeral",
      currentVersionId: s.currentVersionId,
      versionId: j === 0 ? pin : s.currentVersionId,
      state:
        j === 1
          ? "available"
          : mode === "persistent"
            ? "installed"
            : "configured",
    }));
    return {
      adapterType: agent.adapterType,
      supported: true,
      mode,
      entries,
      desiredSkills: [skills[0].key, skills[2].key],
      desiredSkillEntries: [
        { key: skills[0].key, versionId: pin },
        { key: skills[2].key, versionId: null },
      ],
    };
  });
  const posts = [],
    calls = [];
  const f = {
    agents,
    skills,
    snapshots,
    bindings,
    posts,
    calls,
    companyId,
    token,
  };
  async function transport(target, init) {
    const path = target.slice(url.length);
    calls.push(path);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert(init.signal instanceof AbortSignal);
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.equal(init.headers.Origin, url);
    assert.equal(new URL(target).origin, url);
    if (f.mock) return f.mock();
    const base = "/api/companies/" + companyId;
    if (path === base)
      return Response.json({ id: companyId, status: "active" });
    if (path === base + "/agents") return Response.json(agents);
    if (path === base + "/skills") return Response.json(skills);
    const i = agents.findIndex((a) =>
      path.startsWith("/api/agents/" + a.id + "/skills"),
    );
    assert(i >= 0);
    const snapshot = snapshots[i];
    const sync = init.method === "POST";
    assert.equal(
      path,
      "/api/agents/" +
        agents[i].id +
        "/skills" +
        (sync ? "/sync" : "") +
        "?companyId=" +
        companyId,
    );
    if (sync) {
      const body = JSON.parse(init.body);
      posts.push({ agentId: agents[i].id, body });
      assert.deepEqual(body, { mode: "add", desiredSkills: [skills[1].key] });
      snapshot.desiredSkills.push(skills[1].key);
      snapshot.desiredSkillEntries.push({
        key: skills[1].key,
        versionId: null,
      });
      Object.assign(snapshot.entries[1], {
        desired: true,
        managed: true,
        state: snapshot.mode === "persistent" ? "installed" : "configured",
      });
      if (f.afterWrite) f.afterWrite(snapshot);
    } else if (f.onRead) f.onRead(snapshot);
    return Response.json(snapshot);
  }
  f.run = (options = {}) =>
    assignSkills({ url, companyId, token, bindings, ...options }, transport);
  f.apply = (expectedDigest) => f.run({ apply: true, expectedDigest });
  return f;
}

test("preview is read only and stable; add canonical keys only, keeping existing pins and Latest", async () => {
  const f = fixture(),
    original = structuredClone(f.snapshots);
  const p = await f.run();
  assert.equal(p.mode, "preview");
  assert.equal(
    p.digest,
    (await f.run({ bindings: [...f.bindings].reverse() })).digest,
  );
  assert.equal(f.posts.length, 0);
  assert.equal(p.plan.length, 5);
  for (const row of p.plan) {
    assert.equal(row.add[0].key, f.skills[1].key);
    assert.equal(row.add[0].id, f.skills[1].id);
    assert.equal(row.existing[0].id, f.skills[0].id);
  }
  const result = await f.apply(p.digest);
  assert.equal(result.mode, "applied");
  assert.equal(result.verifiedAgentIds.length, 5);
  assert.equal(f.posts.length, 5);
  for (const [i, s] of f.snapshots.entries())
    assert.deepEqual(
      s.desiredSkillEntries.slice(0, 2),
      original[i].desiredSkillEntries,
    );
  const repeat = await f.run();
  assert(repeat.plan.every((row) => row.add.length === 0));
  await f.apply(repeat.digest);
  assert.equal(f.posts.length, 5);
});

test("bad origin, credentials, malformed IDs and repeated bindings never reach transport", async () => {
  const f = fixture();
  for (const url of [
    "http://board.invalid",
    "https://a:b@board.invalid",
    "https://board.invalid/?q=1",
    "file:///a",
    "https://board.invalid/a",
    "https://localhost/../",
    "http://127.0.0.1.example.com",
  ]) {
    await assert.rejects(f.run({ url }));
  }
  for (const input of [
    { token: " " },
    { token: "a\nb" },
    { companyId: "name" },
    { bindings: [] },
    { bindings: [...f.bindings, f.bindings[0]] },
    { bindings: [{ agentId: f.agents[0].id, skills: ["a", "a"] }] },
    { apply: true },
    { apply: "yes" },
  ]) {
    await assert.rejects(f.run(input));
  }
  assert.equal(f.calls.length, 0);
});

test("rejects foreign, ambiguous, unavailable and unsupported inventory before any mutation", async () => {
  for (const change of [
    (f) => (f.agents[1].companyId = randomUUID()),
    (f) => (f.agents[0].status = "terminated"),
    (f) => (f.skills[1].companyId = randomUUID()),
    (f) => f.skills.push({ ...f.skills[1], id: randomUUID() }),
    (f) => f.skills.splice(1, 1),
    (f) => (f.skills[1].trustLevel = "scripts_executables"),
    (f) => (f.skills[1].key = "company/" + randomUUID() + "/mc-item"),
    (f) => (f.snapshots[2].supported = false),
    (f) => (f.snapshots[1].adapterType = "different"),
    (f) => (f.snapshots[1].entries[1].readOnly = true),
    (f) => (f.snapshots[1].entries[1].state = "external"),
    (f) => f.snapshots[0].desiredSkillEntries.pop(),
    (f) => (f.snapshots[0].entries[0].state = "missing"),
  ]) {
    const f = fixture();
    const p = await f.run();
    change(f);
    await assert.rejects(f.apply(p.digest));
    assert.equal(f.posts.length, 0);
  }
});

test("approval binds to the exact version, skill ID, existing pins and pre-write state", async () => {
  for (const change of [
    (f) => (f.skills[1].id = randomUUID()),
    (f) => {
      f.skills[1].currentVersionId = randomUUID();
      for (const s of f.snapshots)
        s.entries[1].currentVersionId = f.skills[1].currentVersionId;
    },
    (f) => (f.snapshots[3].desiredSkillEntries[0].versionId = randomUUID()),
    (f) => {
      let reads = 0;
      f.onRead = (s) => {
        if (++reads === 6) s.desiredSkillEntries[0].versionId = randomUUID();
      };
    },
  ]) {
    const f = fixture(),
      p = await f.run();
    change(f);
    await assert.rejects(f.apply(p.digest));
    assert.equal(f.posts.length, 0);
  }
});

test("missing acknowledgement after a partial write stops without retry or sensitive details", async () => {
  const f = fixture(),
    p = await f.run();
  f.afterWrite = () => {
    if (f.posts.length === 2) throw new Error(f.token);
  };
  await assert.rejects(f.apply(p.digest), (error) => {
    assert.deepEqual(error.verifiedAgentIds, [f.posts[0].agentId]);
    assert.equal(error.uncertainAgentId, f.posts[1].agentId);
    assert(!String(error).includes(f.token));
    return true;
  });
  assert.equal(f.posts.length, 2);
});

test("post-write GET must preserve the original pin even if POST looks successful", async () => {
  const f = fixture(),
    p = await f.run();
  f.onRead = (s) => {
    if (f.posts.length) s.desiredSkillEntries[0].versionId = null;
  };
  await assert.rejects(
    f.apply(p.digest),
    (e) => e.uncertainAgentId === f.posts[0].agentId,
  );
  assert.equal(f.posts.length, 1);
});

test("server and transport error contents are not disclosed", async () => {
  const f = fixture();
  for (const mock of [
    () => new Response(f.token, { status: 500 }),
    () => new Response(f.token),
    () => {
      throw new Error(f.token);
    },
    () => Response.redirect("https://example.invalid"),
  ]) {
    f.mock = mock;
    await assert.rejects(
      f.run(),
      (e) =>
        e.message ===
          "Board request failed or returned an unexpected response" &&
        !String(e).includes(f.token),
    );
  }
});
