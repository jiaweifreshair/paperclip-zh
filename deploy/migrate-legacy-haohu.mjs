#!/usr/bin/env node
/**
 * Idempotent migration & reconciliation tool for legacy Haohu ("三尾鱼/皓湖") assets
 * into Paperclip-zh + `@zhimai/plugin-org`.
 *
 * Migrates and reconciles:
 *   1. 5 standard business flows / 76 steps from `皓湖电商运营/catalog.json`
 *      (with declarative branch rules & desensitized `draftAllowedFields`).
 *   2. 9 company-owned AI role identities (`org_identities`), optionally binding
 *      to existing Paperclip agents by explicit `agentId` or matching name/roleKey.
 *   3. Optional human member role grants (`org_member_roles`).
 *   4. Optional Feishu knowledge source metadata & role ACL grants (enforcing
 *      that restricted sources with non-empty `grants` NEVER enable `syncToWiki`).
 *   5. Optional sanitized baseline organizational decision memories (deduplicated).
 *
 * Usage:
 *   # Dry-run plan + checksum validation (safe default, writes nothing):
 *   node deploy/migrate-legacy-haohu.mjs --catalog ../皓湖电商运营/catalog.json --dry-run
 *
 *   # Apply against live Paperclip-zh + print reconciliation receipt:
 *   PAPERCLIP_URL=https://org.example.com \
 *   PAPERCLIP_COMPANY_ID=<company-uuid> \
 *   PAPERCLIP_TOKEN=<pcp_board_...> \
 *   node deploy/migrate-legacy-haohu.mjs \
 *     --catalog ../皓湖电商运营/catalog.json \
 *     --manifest ./haohu-org-manifest.json \
 *     --apply
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiRequest } from "./bootstrap-org.mjs";

const PLUGIN_ORG_ID = "zhimai.plugin-org";

const HAOHU_REQUIRED_FIELDS = {
  A06: ["资质结论", "历史回款", "在外余额", "评级规则"],
  E03: ["指标定义卡", "可比期明细", "活动日历"],
  N10: ["关联包裹", "出库时间", "服务时限", "最新轨迹", "收货反馈"],
};

const SENSITIVE_DRAFT_FIELD_RE =
  /(?:金额|实付|退款分|毛利|余额|费用|消耗|成交额|账户|银行|卡号|流水|回执|回单|凭证|支付单号|退款号|请求单号|手机号|电话|身份证|密码|密钥|令牌|token|secret)/i;

function deriveSafeDraftAllowedFields(unit, required) {
  const fields = new Set();
  const addSafe = (raw) => {
    const clean = String(raw ?? "").trim().replace(/^[-*·\s]+|[。；;.,\s]+$/g, "");
    if (!clean || clean.length > 32) return;
    if (SENSITIVE_DRAFT_FIELD_RE.test(clean)) return;
    fields.add(clean);
  };
  for (const field of required ?? []) addSafe(field);
  for (const token of String(unit.input ?? "").split(/[、，,/；;\n]+/)) {
    addSafe(token);
  }
  return [...fields].slice(0, 16);
}

/**
 * Load and transform a Haohu `catalog.json` file into portable flow definitions
 * and role definitions matching `@zhimai/plugin-org`'s `haohu-loader.ts`.
 */
export function buildHaohuMigrationPack(catalogPath) {
  const rawText = readFileSync(catalogPath, "utf8");
  const raw = JSON.parse(rawText);
  const sha256 = createHash("sha256").update(rawText).digest("hex");
  const version = `haohu-${String(raw.digest ?? sha256).slice(0, 12)}`;

  const roles = Object.entries(raw.roles ?? {}).map(([roleKey, info]) => ({
    roleKey,
    displayName: String(info?.name ?? roleKey).trim() || roleKey,
  }));

  const plans = (raw.scenes ?? []).map((scene) => {
    const steps = (scene.codes ?? []).map((code) => {
      const unit = raw.units?.[code];
      if (!unit) throw new Error(`Catalog unit "${code}" missing in scene "${scene.id}"`);
      const roleName = raw.roles?.[unit.role]?.name ?? unit.role;
      const requiredFields = HAOHU_REQUIRED_FIELDS[code];
      const draftAllowedFields =
        unit.mode === "draft" ? deriveSafeDraftAllowedFields(unit, requiredFields) : undefined;
      const step = {
        code,
        name: unit.name,
        mode: unit.mode,
        role: unit.role,
        roleName,
        skill: unit.skill,
        input: unit.input,
        output: unit.output,
        check: unit.check,
        fail: unit.fail,
        ...(unit.mode === "compute" ? { calculatorPack: "haohu-ecommerce-v1" } : {}),
        ...(requiredFields ? { requiredFields } : {}),
        ...(draftAllowedFields && draftAllowedFields.length > 0 ? { draftAllowedFields } : {}),
      };

      if (scene.id === "return" && code === "O02") {
        step.options = ["仅退款", "退货退款", "转人工"];
        step.branches = { 仅退款: "O08", 转人工: "$manual" };
      } else if (scene.id === "live" && code === "Q09") {
        step.mode = "gate";
        step.options = ["涉及投放", "不涉及投放", "转人工"];
        step.branches = { 不涉及投放: "$end", 转人工: "$manual" };
      } else if (step.mode === "gate") {
        step.options = ["通过", "退回", "转人工"];
        step.branches = { 转人工: "$manual" };
      }

      return step;
    });

    return {
      scene: scene.id,
      name: scene.name,
      detail: scene.detail,
      steps,
    };
  });

  const totalSteps = plans.reduce((acc, p) => acc + p.steps.length, 0);
  return { version, digest: raw.digest ?? sha256, catalogSha256: sha256, roles, plans, totalSteps };
}

export function validateMigrationManifest(manifest) {
  if (!manifest) {
    return { roles: [], memberRoles: [], feishuSources: [], memories: [] };
  }
  const feishuSources = Array.isArray(manifest.feishuSources) ? manifest.feishuSources : [];
  for (const src of feishuSources) {
    const grants = Array.isArray(src.grants) ? src.grants.filter(Boolean) : [];
    if (src.syncToWiki && grants.length > 0) {
      throw new Error(
        `Invalid Feishu source "${src.sourceKey}": restricted sources with non-empty grants cannot set syncToWiki=true.`,
      );
    }
  }
  return {
    roles: Array.isArray(manifest.roles) ? manifest.roles : [],
    memberRoles: Array.isArray(manifest.memberRoles) ? manifest.memberRoles : [],
    feishuSources,
    memories: Array.isArray(manifest.memories) ? manifest.memories : [],
  };
}

function mergeRoles(catalogRoles, manifestRoles, existingAgents = []) {
  const byKey = new Map();
  for (const r of catalogRoles) byKey.set(r.roleKey, { ...r, agentId: null });
  for (const r of manifestRoles) {
    if (!r?.roleKey) continue;
    const prev = byKey.get(r.roleKey);
    byKey.set(r.roleKey, {
      roleKey: r.roleKey,
      displayName: r.displayName || prev?.displayName || r.roleKey,
      agentId: r.agentId ?? prev?.agentId ?? null,
    });
  }
  // Auto-match unbound roles against active company agents by exact displayName or roleKey.
  const activeAgents = existingAgents.filter((a) => a && a.status !== "terminated");
  for (const entry of byKey.values()) {
    if (entry.agentId) continue;
    const matched = activeAgents.find(
      (a) =>
        a.name === entry.displayName ||
        String(a.role ?? "").toLowerCase() === entry.roleKey.toLowerCase(),
    );
    if (matched?.id) entry.agentId = matched.id;
  }
  return [...byKey.values()];
}

export async function runHaohuMigration(opts, fetchFn = fetch) {
  const pack = buildHaohuMigrationPack(opts.catalogPath);
  const rawManifest = opts.manifestPath
    ? JSON.parse(readFileSync(opts.manifestPath, "utf8"))
    : null;
  const manifest = validateMigrationManifest(rawManifest);

  const online = Boolean(opts.url && opts.companyId);
  if (opts.apply && !online) {
    throw new Error("--apply requires PAPERCLIP_URL (--url) and PAPERCLIP_COMPANY_ID (--company-id).");
  }

  let existingAgents = [];
  let beforeFlows = null;
  let beforeGov = null;
  let beforeMemories = [];

  if (online) {
    const [agentsRes, flowsRes, govRes, memRes] = await Promise.all([
      apiRequest(opts.url, opts.token, `/api/companies/${encodeURIComponent(opts.companyId)}/agents`, {}, fetchFn).catch(() => []),
      apiRequest(opts.url, opts.token, `/api/plugins/${PLUGIN_ORG_ID}/data/flows`, {
        method: "POST",
        body: { companyId: opts.companyId, params: { limit: 100 } },
      }, fetchFn),
      apiRequest(opts.url, opts.token, `/api/plugins/${PLUGIN_ORG_ID}/data/governance`, {
        method: "POST",
        body: { companyId: opts.companyId, params: {} },
      }, fetchFn),
      apiRequest(opts.url, opts.token, `/api/plugins/${PLUGIN_ORG_ID}/data/memories`, {
        method: "POST",
        body: { companyId: opts.companyId, params: { limit: 100 } },
      }, fetchFn),
    ]);
    existingAgents = Array.isArray(agentsRes) ? agentsRes : [];
    beforeFlows = flowsRes?.data ?? null;
    beforeGov = govRes?.data ?? null;
    beforeMemories = Array.isArray(memRes?.data) ? memRes.data : [];
  }

  const desiredRoles = mergeRoles(pack.roles, manifest.roles, existingAgents);
  const existingMemKeys = new Set(
    beforeMemories.map((m) => `${String(m.scene ?? "")}::${String(m.summary ?? "").trim()}`),
  );
  const pendingMemories = manifest.memories.filter(
    (m) => !existingMemKeys.has(`${String(m.scene ?? "")}::${String(m.summary ?? "").trim()}`),
  );

  const planSummary = {
    version: pack.version,
    catalogDigest: pack.digest,
    flowCount: pack.plans.length,
    totalSteps: pack.totalSteps,
    scenes: pack.plans.map((p) => ({ scene: p.scene, name: p.name, steps: p.steps.length })),
    roleCount: desiredRoles.length,
    boundRoleCount: desiredRoles.filter((r) => Boolean(r.agentId)).length,
    memberRoleGrantCount: manifest.memberRoles.length,
    feishuSourceCount: manifest.feishuSources.length,
    feishuRestrictedCount: manifest.feishuSources.filter((s) => (s.grants?.length ?? 0) > 0).length,
    memoryCount: manifest.memories.length,
    newMemoriesToInsert: pendingMemories.length,
  };

  if (!opts.apply) {
    return {
      mode: "dry-run",
      ok: true,
      online,
      plan: planSummary,
      existing: online
        ? {
            definitions: beforeFlows?.definitions?.length ?? 0,
            identities: beforeGov?.identities?.length ?? 0,
            memberRoles: beforeGov?.memberRoles?.filter((r) => r.status === "active").length ?? 0,
            feishuSources: beforeGov?.feishuSources?.length ?? 0,
            memories: beforeMemories.length,
          }
        : null,
    };
  }

  const applied = {
    flowsInstalled: 0,
    identitiesRegistered: 0,
    memberRolesGranted: 0,
    feishuSourcesConnected: 0,
    memoriesRecorded: 0,
  };

  // 1) Install / upgrade flow definitions (5 scenes / 76 steps).
  await apiRequest(
    opts.url,
    opts.token,
    `/api/plugins/${PLUGIN_ORG_ID}/actions/flow-install`,
    {
      method: "POST",
      body: {
        companyId: opts.companyId,
        params: { version: pack.version, plans: pack.plans },
      },
    },
    fetchFn,
  );
  applied.flowsInstalled = pack.plans.length;

  // 2) Register 9 company-owned AI identities.
  for (const role of desiredRoles) {
    await apiRequest(
      opts.url,
      opts.token,
      `/api/plugins/${PLUGIN_ORG_ID}/actions/identity-register`,
      {
        method: "POST",
        body: {
          companyId: opts.companyId,
          params: {
            roleKey: role.roleKey,
            displayName: role.displayName,
            ...(role.agentId ? { agentId: role.agentId } : {}),
          },
        },
      },
      fetchFn,
    );
    applied.identitiesRegistered += 1;
  }

  // 3) Grant human member business roles.
  for (const grant of manifest.memberRoles) {
    if (!grant?.userId || !grant?.roleKey) continue;
    await apiRequest(
      opts.url,
      opts.token,
      `/api/plugins/${PLUGIN_ORG_ID}/actions/member-role-set`,
      {
        method: "POST",
        body: {
          companyId: opts.companyId,
          params: {
            userId: grant.userId,
            roleKey: grant.roleKey,
            action: "grant",
          },
        },
      },
      fetchFn,
    );
    applied.memberRolesGranted += 1;
  }

  // 4) Connect Feishu source metadata & ACL grants (metadata-only if no live Feishu token/sync fails).
  for (const src of manifest.feishuSources) {
    await apiRequest(
      opts.url,
      opts.token,
      `/api/plugins/${PLUGIN_ORG_ID}/actions/feishu-connect`,
      {
        method: "POST",
        body: {
          companyId: opts.companyId,
          params: src,
        },
      },
      fetchFn,
    );
    applied.feishuSourcesConnected += 1;
  }

  // 5) Record deduplicated baseline decision memories.
  for (const mem of pendingMemories) {
    await apiRequest(
      opts.url,
      opts.token,
      `/api/plugins/${PLUGIN_ORG_ID}/actions/memory-record`,
      {
        method: "POST",
        body: {
          companyId: opts.companyId,
          params: {
            scene: mem.scene,
            roleKey: mem.roleKey ?? "org",
            summary: mem.summary,
            rationale: mem.rationale ?? "",
            ...(mem.entityRefs ? { entityRefs: mem.entityRefs } : {}),
          },
        },
      },
      fetchFn,
    );
    applied.memoriesRecorded += 1;
  }

  // 6) Post-apply reconciliation read-back.
  const [afterFlowsRes, afterGovRes, afterMemRes] = await Promise.all([
    apiRequest(opts.url, opts.token, `/api/plugins/${PLUGIN_ORG_ID}/data/flows`, {
      method: "POST",
      body: { companyId: opts.companyId, params: { limit: 100 } },
    }, fetchFn),
    apiRequest(opts.url, opts.token, `/api/plugins/${PLUGIN_ORG_ID}/data/governance`, {
      method: "POST",
      body: { companyId: opts.companyId, params: {} },
    }, fetchFn),
    apiRequest(opts.url, opts.token, `/api/plugins/${PLUGIN_ORG_ID}/data/memories`, {
      method: "POST",
      body: { companyId: opts.companyId, params: { limit: 100 } },
    }, fetchFn),
  ]);

  const afterDefs = afterFlowsRes?.data?.definitions ?? [];
  const matchingVersionDefs = afterDefs.filter((d) => d.version === pack.version);
  const actualSteps = matchingVersionDefs.reduce((acc, d) => acc + Number(d.stepCount ?? 0), 0);
  const actualIdentities = afterGovRes?.data?.identities ?? [];
  const actualMemberRoles = (afterGovRes?.data?.memberRoles ?? []).filter((r) => r.status === "active");
  const actualSources = afterGovRes?.data?.feishuSources ?? [];
  const actualMemories = Array.isArray(afterMemRes?.data) ? afterMemRes.data : [];

  const checks = {
    flowsMatched: matchingVersionDefs.length === pack.plans.length,
    stepsMatched: actualSteps === pack.totalSteps,
    rolesCovered: desiredRoles.every((r) => actualIdentities.some((i) => i.roleKey === r.roleKey)),
    feishuSourcesCovered: manifest.feishuSources.every((s) =>
      actualSources.some((a) => a.sourceKey === s.sourceKey),
    ),
    memoriesCovered: manifest.memories.every((m) =>
      actualMemories.some((a) => a.scene === m.scene && a.summary === m.summary),
    ),
  };

  return {
    mode: "apply",
    ok: Object.values(checks).every(Boolean),
    plan: planSummary,
    applied,
    reconciliation: {
      expectedFlows: pack.plans.length,
      actualFlowsForVersion: matchingVersionDefs.length,
      expectedSteps: pack.totalSteps,
      actualStepsForVersion: actualSteps,
      expectedRoles: desiredRoles.length,
      actualIdentities: actualIdentities.length,
      activeMemberRoles: actualMemberRoles.length,
      feishuSources: actualSources.length,
      memories: actualMemories.length,
      checks,
    },
  };
}

function parseArgs(argv) {
  const opts = {
    url: (process.env.PAPERCLIP_URL ?? "").replace(/\/+$/, ""),
    companyId: (process.env.PAPERCLIP_COMPANY_ID ?? "").trim(),
    token: (process.env.PAPERCLIP_TOKEN ?? "").trim(),
    catalogPath: "",
    manifestPath: "",
    apply: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url") opts.url = String(argv[++i] ?? "").replace(/\/+$/, "");
    else if (arg === "--company-id") opts.companyId = String(argv[++i] ?? "").trim();
    else if (arg === "--token") opts.token = String(argv[++i] ?? "").trim();
    else if (arg === "--catalog") opts.catalogPath = String(argv[++i] ?? "").trim();
    else if (arg === "--manifest") opts.manifestPath = String(argv[++i] ?? "").trim();
    else if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.apply = false;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node migrate-legacy-haohu.mjs --catalog <catalog.json> [--manifest <org.json>] [--dry-run | --apply] [--url <origin> --company-id <uuid> --token <bearer>]",
      );
      process.exit(0);
    }
  }
  if (!opts.catalogPath) {
    throw new Error("--catalog <path/to/catalog.json> is required.");
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    runHaohuMigration(opts)
      .then((report) => {
        console.log(JSON.stringify(report, null, 2));
        if (!report.ok) process.exit(2);
      })
      .catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
