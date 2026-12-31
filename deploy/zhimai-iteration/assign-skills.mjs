// Incremental board assignment for an already imported project. No CLI or implicit credentials.
import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";

const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const slug = (v) =>
  typeof v === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v);
const unique = (a) => new Set(a).size === a.length;
const hash = (data) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
function check(ok, message) {
  if (!ok) throw new Error(message);
}

function board(url, token, transport) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    throw new Error("Invalid board origin");
  }
  const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$/.test(
    origin,
  );
  check(
    (local || origin.startsWith("https://")) &&
      (url === origin || url === origin + "/"),
    "Use an HTTPS origin or HTTP loopback",
  );
  check(
    typeof token === "string" && /^[\x21-\x7e]+$/.test(token),
    "Missing or invalid board credential",
  );
  const call = async (route, body) => {
    // Do not propagate transport exceptions, body excerpts, URLs or server messages.
    try {
      const res = await transport(origin + "/api/" + route, {
        method: body ? "POST" : "GET",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
        headers: {
          Origin: origin,
          Authorization: "Bearer " + token,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!res.ok || res.status !== 200 || res.redirected) throw new Error();
      return JSON.parse(await res.text());
    } catch {
      throw new Error(
        "Board request failed or returned an unexpected response",
      );
    }
  };
  return { origin, call };
}

function select(rows, companyId, name) {
  const localKey = "company/" + companyId + "/" + name;
  const matches = rows.filter(
    (r) => r.slug === name || r.key === name || r.key === localKey,
  );
  const r = matches[0];
  check(
    matches.length === 1 &&
      r.slug === name &&
      (r.key === localKey ||
        r.key === name ||
        (/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)+$/.test(r.key) &&
          !r.key.startsWith("company/"))) &&
      rows.filter((x) => x.key === r.key).length === 1,
    "Missing or ambiguous company skill",
  );
  check(
    r.compatibility === "compatible" &&
      r.trustLevel === "markdown_only" &&
      same(r.fileInventory, [{ path: "SKILL.md", kind: "skill" }]),
    "Expected a compatible Markdown-only skill",
  );
  check(
    uuid(r.currentVersionId) ||
      (r.currentVersionId === null && Number.isFinite(Date.parse(r.updatedAt))),
    "Cannot establish skill revision",
  );
  return {
    slug: name,
    id: r.id,
    key: r.key,
    currentVersionId: r.currentVersionId,
    ...(r.currentVersionId === null ? { updatedAt: r.updatedAt } : {}),
  };
}

async function inventory(call, companyId, requested) {
  const path = "companies/" + companyId;
  const company = await call(path);
  check(
    company?.id === companyId && company.status === "active",
    "Wrong or inactive company",
  );
  const agents = await call(path + "/agents");
  const skills = await call(path + "/skills");
  for (const rows of [agents, skills]) {
    check(
      Array.isArray(rows) &&
        rows.every((r) => r?.companyId === companyId && uuid(r.id)) &&
        unique(rows.map((r) => r.id)),
      "Invalid company inventory",
    );
  }
  return requested.map(({ agentId, skills: names }) => {
    const agent = agents.find((a) => a.id === agentId);
    check(
      agent &&
        ["active", "idle", "paused"].includes(agent.status) &&
        typeof agent.adapterType === "string" &&
        /^[a-z0-9_-]+$/.test(agent.adapterType),
      "Unknown or unavailable agent",
    );
    return {
      agentId,
      adapterType: agent.adapterType,
      status: agent.status,
      targets: names.map((n) => select(skills, companyId, n)),
    };
  });
}

// desiredSkillEntries stores assignment pins. A runtime entry's resolved version
// may be the current release even though the stored assignment follows Latest.
function inspect(agent, snapshot) {
  const { agentId, adapterType, targets } = agent;
  check(
    snapshot?.supported === true &&
      snapshot.adapterType === adapterType &&
      ["persistent", "ephemeral"].includes(snapshot.mode),
    "Unsupported or changed skill adapter",
  );
  const { mode, desiredSkills, desiredSkillEntries: pins, entries } = snapshot;
  check(
    Array.isArray(entries) &&
      Array.isArray(desiredSkills) &&
      unique(desiredSkills) &&
      desiredSkills.every(
        (k) => typeof k === "string" && k.length && k.trim() === k,
      ) &&
      Array.isArray(pins) &&
      pins.length === desiredSkills.length &&
      pins.every(
        (p) =>
          desiredSkills.includes(p?.key) &&
          (p.versionId === null || uuid(p.versionId)),
      ) &&
      unique(pins.map((p) => p.key)),
    "Invalid assignment or pin inventory",
  );
  const current = new Map(pins.map((p) => [p.key, p.versionId]));
  const add = [],
    existing = [];
  for (const skill of targets) {
    const rows = entries.filter(
      (e) =>
        e?.key === skill.key ||
        e?.key === skill.slug ||
        e?.runtimeName === skill.slug,
    );
    const entry = rows[0];
    const assigned = current.has(skill.key);
    check(
      rows.length === 1 &&
        entry.key === skill.key &&
        entry.desired === assigned &&
        !entry.readOnly &&
        (!entry.origin || entry.origin === "company_managed") &&
        (entry.currentVersionId === undefined ||
          entry.currentVersionId === skill.currentVersionId) &&
        (assigned
          ? entry.managed && ["installed", "configured"].includes(entry.state)
          : entry.state === "available"),
      "Ambiguous, conflicting or unavailable runtime skill",
    );
    check(
      skill.key === skill.slug || !current.has(skill.slug),
      "Legacy skill reference requires review",
    );
    (assigned ? existing : add).push(skill);
  }
  // The native sync may drop a stale pin when it cannot resolve a reference.
  for (const [key, pin] of current) {
    const assigned = entries.filter(
      (e) => e?.key === key && e.desired === true,
    );
    check(
      assigned.length === 1 &&
        (!pin ||
          (assigned[0].managed &&
            ["installed", "configured"].includes(assigned[0].state))),
      "Unverifiable existing binding",
    );
  }
  return {
    plan: { agentId, adapterType, mode, add, existing },
    pins: [...current].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}

export async function assignSkills(
  { url, companyId, token, bindings, apply = false, expectedDigest },
  transport = fetch,
) {
  check(
    uuid(companyId) &&
      typeof apply === "boolean" &&
      Array.isArray(bindings) &&
      bindings.length > 0 &&
      bindings.every(
        (b) =>
          uuid(b?.agentId) &&
          Array.isArray(b.skills) &&
          b.skills.length > 0 &&
          b.skills.every(slug) &&
          unique(b.skills),
      ) &&
      unique(bindings.map((b) => b.agentId)),
    "Use distinct agent IDs and skill slugs",
  );
  if (apply)
    check(
      typeof expectedDigest === "string" &&
        /^[0-9a-f]{64}$/.test(expectedDigest),
      "Reviewed preview digest required",
    );
  const requested = bindings
    .map((b) => ({ agentId: b.agentId, skills: [...b.skills].sort() }))
    .sort((a, b) => (a.agentId < b.agentId ? -1 : 1));
  const { origin, call } = board(url, token, transport);
  const agents = await inventory(call, companyId, requested);
  const route = (agent, sync = false) =>
    "agents/" +
    agent.agentId +
    "/skills" +
    (sync ? "/sync" : "") +
    "?companyId=" +
    companyId;
  const read = async (agent) => inspect(agent, await call(route(agent)));
  const baseline = [];
  for (const agent of agents) baseline.push(await read(agent));
  const plan = baseline.map((b) => b.plan);
  const digest = hash({ origin, companyId, agents, baseline });
  const verifiedAgentIds = [];
  const result = { companyId, digest, plan, verifiedAgentIds };
  if (!apply) return { ...result, mode: "preview" };
  check(expectedDigest === digest, "Approved plan changed; preview again");

  let attemptedAgentId = null;
  try {
    for (const [i, agent] of agents.entries()) {
      const { add } = plan[i];
      if (!add.length) continue;
      // /skills/sync has no compare-and-set. Recheck just before each POST.
      const [fresh] = await inventory(call, companyId, [requested[i]]);
      check(
        same(fresh, agent) && same(await read(agent), baseline[i]),
        "Assignment changed before sync",
      );
      const keys = add.map((s) => s.key);
      const expected = new Map(baseline[i].pins);
      for (const key of keys) expected.set(key, null);
      const verify = (after) =>
        check(
          after.plan.add.length === 0 &&
            after.plan.mode === plan[i].mode &&
            same(new Map(after.pins), expected),
          "Assignment readback mismatch",
        );
      attemptedAgentId = agent.agentId;
      const receipt = await call(route(agent, true), {
        mode: "add",
        desiredSkills: keys,
      });
      verify(inspect(agent, receipt));
      const [actual] = await inventory(call, companyId, [requested[i]]);
      check(same(actual, agent), "Company inventory changed during sync");
      verify(await read(actual));
      verifiedAgentIds.push(agent.agentId);
      attemptedAgentId = null;
    }
  } catch {
    const error = new Error(
      "Assignment stopped. Inspect current bindings and version pins before a new preview. Do not retry automatically.",
    );
    error.verifiedAgentIds = verifiedAgentIds;
    error.uncertainAgentId = attemptedAgentId;
    throw error;
  }
  return { ...result, mode: "applied" };
}
