// Standalone board client for reviewed, Markdown-only iteration packages.
// No CLI, environment access, persistence, automatic retries or credential logging.
import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";

const id = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const slug = (s) =>
  typeof s === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
const empty = (a) => Array.isArray(a) && a.length === 0;
const unique = (a) => Array.isArray(a) && new Set(a).size === a.length;
const validName = (s) =>
  typeof s === "string" && s.length > 0 && s === s.trim();
class BoardCheckError extends Error {}
function check(ok, reason) {
  if (!ok) throw new BoardCheckError(reason);
}
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, stable(v[k])]),
    );
  return v;
}
export function digestOf(v) {
  return createHash("sha256")
    .update(JSON.stringify(stable(v)))
    .digest("hex");
}
export function requestFor(url, token, transport) {
  let endpoint;
  try {
    endpoint = new URL(url);
  } catch {
    throw new Error("Invalid board origin");
  }
  const local =
    endpoint.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname);
  check(
    (local || endpoint.protocol === "https:") &&
      [endpoint.origin, endpoint.origin + "/"].includes(url),
    "Use an HTTPS board origin or local loopback",
  );
  check(
    typeof token === "string" && /^[\x21-\x7e]+$/.test(token),
    "An authorized board credential is required",
  );
  const origin = endpoint.origin;
  const call = async (path, body) => {
    const method = body ? "POST" : "GET";
    let res;
    try {
      res = await transport(origin + "/api/" + path, {
        method,
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(90000),
        headers: {
          Origin: origin,
          Authorization: "Bearer " + token,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error("Board request failed");
    }
    check(
      res?.ok && !res.redirected && res.status !== 202,
      "Unexpected board response (HTTP " + (Number(res?.status) || 0) + ")",
    );
    try {
      return JSON.parse(await res.text());
    } catch {
      throw new Error("Expected a JSON board response");
    }
  };
  return { call, origin };
}

function prepare(source, companyId) {
  check(
    source?.type === "inline" && source.files && !Array.isArray(source.files),
    "An inline package is required",
  );
  const { files, expectedFileCount, rootPath } = structuredClone(source);
  const paths = Object.keys(files);
  check(
    expectedFileCount === paths.length && paths.includes("COMPANY.md"),
    "Missing or truncated package",
  );
  check(
    rootPath == null ||
      (slug(rootPath) && !["agents", "projects", "skills"].includes(rootPath)),
    "Invalid package root",
  );
  const full = paths.some((s) => s.startsWith("agents/"));
  const permitted =
    /^(?:COMPANY\.md|\.paperclip\.yaml|skills\/[a-z0-9-]+\/SKILL\.md|agents\/[a-z0-9-]+\/AGENTS\.md|projects\/[a-z0-9-]+\/(?:PROJECT\.md|tasks\/[a-z0-9-]+\/TASK\.md))$/;
  check(
    paths.every(
      (p) =>
        permitted.test(p) &&
        typeof files[p] === "string" &&
        files[p].trim().length > 0,
    ),
    "Unexpected package files",
  );
  if (full)
    check(
      paths.includes(".paperclip.yaml"),
      "Full package must explicitly disable automation",
    );
  const include = {
    company: false,
    agents: full,
    projects: full,
    issues: full,
    skills: true,
  };
  return {
    source: {
      type: "inline",
      files,
      expectedFileCount,
      ...(rootPath ? { rootPath } : {}),
    },
    include,
    target: { mode: "existing_company", companyId },
    collisionStrategy: "skip",
  };
}

function review(req, response) {
  const { source, include, target } = req;
  const { manifest: m, plan, selectedAgentSlugs } = response;
  check(
    response.targetCompanyId === target.companyId &&
      response.collisionStrategy === "skip" &&
      equal(response.include, include) &&
      plan?.companyAction === "none" &&
      equal(response.files, source.files),
    "Preview target or package changed",
  );
  check(
    empty(response.warnings) &&
      empty(response.errors) &&
      empty(response.envInputs) &&
      empty(m.envInputs) &&
      ["labels", "blobs", "embeddedAssets"].every((k) => empty(m[k] ?? [])),
    "Preview has warnings, errors or unsupported dependencies",
  );
  const full = include.agents;
  check(
    m.agents.length === (full ? 5 : 0) &&
      m.projects.length === (full ? 1 : 0) &&
      m.issues.length === (full ? 1 : 0) &&
      m.skills.length > 0,
    "Unexpected package scope",
  );
  const paths = [...m.agents, ...m.projects, ...m.issues, ...m.skills].map(
    (x) => x.path,
  );
  check(
    unique(paths) &&
      equal(
        paths.sort(),
        Object.keys(source.files)
          .filter((p) => !["COMPANY.md", ".paperclip.yaml"].includes(p))
          .sort(),
      ),
    "Unaccounted package files",
  );
  for (const [rows, actions] of [
    [m.agents, plan.agentPlans],
    [m.projects, plan.projectPlans],
    [m.issues, plan.issuePlans],
  ]) {
    check(
      actions.length === rows.length &&
        unique(rows.map((r) => r.slug)) &&
        unique(rows.map((r) => r.name ?? r.title)),
      "Ambiguous plan",
    );
    for (const row of rows) {
      const a = actions.find((x) => x.slug === row.slug);
      check(
        slug(row.slug) &&
          validName(row.name ?? row.title) &&
          a?.action === "create" &&
          !a.existingAgentId &&
          !a.existingProjectId &&
          (a.plannedName ?? a.plannedTitle) === (row.name ?? row.title),
        "Creation conflict or name change",
      );
    }
  }
  const skills = m.skills.map((s) => s.slug);
  check(
    unique(skills) &&
      m.skills.every(
        (s) =>
          slug(s.slug) &&
          s.key === s.slug &&
          s.path === "skills/" + s.slug + "/SKILL.md" &&
          s.sourceLocator === null &&
          s.sourceType === "catalog" &&
          !s.sourceRef &&
          equal(s.fileInventory, [{ path: "SKILL.md", kind: "skill" }]),
      ),
    "Only standalone Markdown skills are supported",
  );
  const agents = m.agents.map((a) => a.slug);
  check(
    equal([...selectedAgentSlugs].sort(), [...agents].sort()),
    "Unexpected agent selection",
  );
  for (const a of m.agents) {
    check(
      a.path === "agents/" + a.slug + "/AGENTS.md" &&
        unique(a.skills) &&
        a.skills.length > 0 &&
        a.skills.every((s) => skills.includes(s)) &&
        !a.reportsToExistingAgentId &&
        !a.reportsToExistingAgentSlug &&
        (!a.reportsToSlug || agents.includes(a.reportsToSlug)) &&
        equal(a.permissions, {}) &&
        empty(a.permissionGrants ?? []) &&
        equal(a.adapterConfig, {}) &&
        a.adapterType === "process" &&
        !a.runner &&
        a.budgetMonthlyCents === 0 &&
        a.runtimeConfig?.heartbeat?.enabled === false &&
        equal(Object.keys(a.runtimeConfig), ["heartbeat"]) &&
        Object.values(a.runtimeConfig.heartbeat).every((x) => x === false),
      "Unexpected agent configuration",
    );
  }
  if (full) {
    const [p] = m.projects,
      [r] = m.issues;
    check(
      empty(p.workspaces) &&
        !p.executionWorkspacePolicy &&
        !p.env &&
        agents.includes(p.leadAgentSlug) &&
        r.projectSlug === p.slug &&
        agents.includes(r.assigneeAgentSlug) &&
        r.recurring === true &&
        !r.legacyRecurrence &&
        r.status === "paused" &&
        empty(r.routine?.triggers) &&
        !r.assigneeAdapterOverrides &&
        !r.executionWorkspaceSettings,
      "Blocked workspace, unassigned task or active automation",
    );
  }
  return m;
}

async function readInventory(call, companyId, full) {
  const out = {};
  for (const key of full
    ? ["agents", "projects", "routines", "skills"]
    : ["skills"]) {
    const list = await call(
      "companies/" +
        companyId +
        "/" +
        key +
        (key === "projects" ? "?includeArchived=true" : ""),
    );
    check(
      Array.isArray(list) &&
        list.every((s) => s.companyId === companyId && id(s.id)) &&
        unique(list.map((s) => s.id)),
      "Cannot verify company inventory",
    );
    out[key] = list;
  }
  return out;
}

async function sameSkill(call, companyId, source, expected, row) {
  check(
    row.slug === expected.slug &&
      validName(row.key) &&
      equal(row.fileInventory, [{ path: "SKILL.md", kind: "skill" }]),
    "Ambiguous skill or extra files",
  );
  const file = await call(
    "companies/" + companyId + "/skills/" + row.id + "/files?path=SKILL.md",
  );
  check(
    file?.skillId === row.id &&
      file.path === "SKILL.md" &&
      file.content === source.files[expected.path] &&
      !file.executable &&
      (file.encoding ?? "utf8") === "utf8" &&
      (row.currentVersionId ?? null) === (file.versionId ?? null),
    "Skill conflict: content or version mismatch",
  );
}
function findSkill(rows, companyId, slug) {
  const matches = rows.filter(
    (s) =>
      s.slug === slug ||
      s.key === slug ||
      s.key === "company/" + companyId + "/" + slug,
  );
  check(matches.length <= 1, "Multiple skills match the same key or slug");
  return matches[0];
}
async function inspect(call, req, m) {
  const {
    target: { companyId },
    include,
    source,
  } = req;
  const inventory = await readInventory(call, companyId, include.agents);
  const plan = { agents: [], projects: [], routines: [], skills: [] };
  for (const [key, rows] of [
    ["agents", m.agents],
    ["projects", m.projects],
    ["routines", m.issues],
  ]) {
    for (const row of rows) {
      const name = row.name ?? row.title;
      check(
        !inventory[key].some(
          (x) =>
            (x.name ?? x.title) === name ||
            x.urlKey === row.slug ||
            x.slug === row.slug,
        ),
        "Resource name or slug already in use",
      );
      plan[key].push({
        slug: row.slug,
        name,
        ...(row.skills ? { skills: row.skills } : {}),
      });
    }
  }
  for (const skill of m.skills) {
    const existing = findSkill(inventory.skills, companyId, skill.slug);
    if (existing) await sameSkill(call, companyId, source, skill, existing);
    plan.skills.push({
      slug: skill.slug,
      action: existing ? "reuse" : "create",
      ...(existing
        ? {
            id: existing.id,
            key: existing.key,
            version: existing.currentVersionId ?? null,
          }
        : {}),
    });
  }
  return plan;
}

async function verifyReceipt(call, req, m, plan, receipt) {
  const {
    target: { companyId },
    include,
    source,
  } = req;
  check(
    receipt.company?.id === companyId &&
      receipt.company.action === "unchanged" &&
      empty(receipt.envInputs),
    "Unexpected company mutation",
  );
  const inventory = await readInventory(call, companyId, include.agents);
  const verified = {
    agents: {},
    projects: {},
    routines: {},
    skills: {},
    skillKeys: {},
    runtimeSupport: {},
  };
  const expectedWarnings = [];
  for (const key of ["skills", "agents", "projects", "routines"]) {
    const reports = receipt[key];
    check(
      Array.isArray(reports) &&
        reports.length === plan[key].length &&
        unique(reports.map((r) => r.id)),
      "Incomplete import receipt",
    );
    for (const item of plan[key]) {
      const report = reports.find((r) => r.slug === item.slug);
      const expected = item.action === "reuse" ? "skipped" : "created";
      check(
        report?.action === expected &&
          id(report.id) &&
          (!item.id || item.id === report.id),
        "Unexpected import action",
      );
      const row = inventory[key].find((r) => r.id === report.id);
      check(row, "Missing resource on read-back");
      if (key === "skills") {
        check(
          row === findSkill(inventory.skills, companyId, item.slug) &&
            report.originalSlug === item.slug &&
            row.key === report.key &&
            (!item.key ||
              (item.key === row.key &&
                item.version === (row.currentVersionId ?? null))),
          "Skill identity changed",
        );
        await sameSkill(
          call,
          companyId,
          source,
          m.skills.find((s) => s.slug === item.slug),
          row,
        );
        verified.skillKeys[item.slug] = row.key;
        if (item.id)
          expectedWarnings.push(
            "Skipped skill " +
              item.slug +
              "; existing skill " +
              item.slug +
              " was kept.",
          );
      } else {
        check(
          (row.name ?? row.title) === item.name &&
            inventory[key].filter((x) => (x.name ?? x.title) === item.name)
              .length === 1,
          "Unexpected resource on read-back",
        );
        if (key === "agents") {
          check(row.status === "paused", "Agent is not paused");
          const snapshot = await call(
            "agents/" + row.id + "/skills?companyId=" + companyId,
          );
          check(
            Array.isArray(snapshot?.desiredSkills) &&
              item.skills.every((skill) =>
                snapshot.desiredSkills.includes(verified.skillKeys[skill]),
              ),
            "Agent skill binding missing",
          );
          verified.runtimeSupport[item.slug] = snapshot.supported === true;
        }
        if (key === "routines") {
          const [routine] = m.issues;
          check(
            row.status === "paused" &&
              empty(row.triggers) &&
              row.projectId === verified.projects[routine.projectSlug] &&
              row.assigneeAgentId ===
                verified.agents[routine.assigneeAgentSlug],
            "Routine or its assignment does not match",
          );
        }
      }
      verified[key][item.slug] = row.id;
    }
  }
  check(
    equal(receipt.warnings?.sort(), expectedWarnings.sort()),
    "Unexpected import warnings",
  );
  return verified;
}

/**
 * Preview or import one trusted inline package using a board-authorized origin.
 * An approval digest is an optimistic guard, not a server transaction. No retries:
 * after a transport or read-back failure reconcile the board before resubmission.
 */
export async function importIteration(
  { url, companyId, token, source, apply = false, expectedDigest },
  transport = fetch,
) {
  check(
    id(companyId) && typeof apply === "boolean",
    "Explicit company id and boolean apply are required",
  );
  if (apply)
    check(
      typeof expectedDigest === "string" &&
        /^[a-f0-9]{64}$/.test(expectedDigest),
      "Approved preview digest required",
    );
  const { call, origin } = requestFor(url, token, transport);
  const req = prepare(source, companyId);
  const preview = await call("companies/import/preview", req);
  const manifest = review(req, preview);
  const plan = await inspect(call, req, manifest);
  // The parser stamps each invocation with a new generatedAt value.
  const { generatedAt, ...config } = manifest;
  const digest = digestOf({
    origin,
    req,
    pauseAutomations: true,
    config,
    plan,
    actions: preview.plan,
    company: preview.targetCompanyName,
  });
  const result = {
    companyId,
    kind: req.include.agents ? "full" : "skills",
    digest,
    plan,
  };
  if (!apply) return { ...result, mode: "preview" };
  check(expectedDigest === digest, "Approved plan changed; preview again");
  let verified;
  try {
    const receipt = await call("companies/import", {
      ...req,
      pauseAutomations: true,
    });
    verified = await verifyReceipt(call, req, manifest, plan, receipt);
  } catch (error) {
    const detail =
      error instanceof BoardCheckError
        ? error.message
        : "Request or response processing failed";
    throw new Error(
      "Import outcome uncertain. " +
        detail +
        ". Do not retry before checking the board. No automatic rollback was performed.",
    );
  }
  return { ...result, mode: "applied", verified };
}
