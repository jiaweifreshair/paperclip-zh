import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bootstrapOrganization } from "./bootstrap-org.mjs";
import {
  buildHaohuMigrationPack,
  runHaohuMigration,
  validateMigrationManifest,
} from "./migrate-legacy-haohu.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REAL_HAOHU_CATALOG = path.resolve(__dirname, "../../皓湖电商运营/catalog.json");

test("buildHaohuMigrationPack parses real 皓湖电商运营/catalog.json into 5 flows, 76 steps, and 9 roles", () => {
  const pack = buildHaohuMigrationPack(REAL_HAOHU_CATALOG);

  assert.equal(pack.plans.length, 5);
  assert.equal(pack.totalSteps, 76);
  assert.equal(pack.roles.length, 9);
  const ret = pack.plans.find((p) => p.scene === "return");
  const o02 = ret?.steps.find((s) => s.code === "O02");
  assert.deepEqual(o02?.branches, { 仅退款: "O08", 转人工: "$manual" });
  const live = pack.plans.find((p) => p.scene === "live");
  const q09 = live?.steps.find((s) => s.code === "Q09");
  assert.equal(q09?.mode, "gate");
  assert.deepEqual(q09?.branches, { 不涉及投放: "$end", 转人工: "$manual" });
});

test("validateMigrationManifest rejects restricted Feishu source with syncToWiki=true", () => {
  assert.throws(
    () =>
      validateMigrationManifest({
        feishuSources: [
          { sourceKey: "finance-ledger", sourceType: "bitable", token: "tok", grants: ["finance"], syncToWiki: true },
        ],
      }),
    /restricted sources with non-empty grants cannot set syncToWiki=true/,
  );
});

test("bootstrapOrganization installs/enables plugins, bootstraps admin, and grants all_agents connector access", async () => {
  const companyId = "11111111-1111-4111-8111-111111111111";
  const calls = [];
  const installedPlugins = [];

  const mockFetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, pathname, body });

    if (pathname === "/api/health") {
      return Response.json({ status: "ok", deploymentMode: "authenticated" });
    }
    if (pathname === "/api/plugins" && method === "GET") {
      return Response.json(installedPlugins);
    }
    if (pathname === "/api/plugins/install" && method === "POST") {
      const key = body.packageName.includes("wiki")
        ? "paperclipai.plugin-llm-wiki"
        : "zhimai.plugin-org";
      const rec = { id: `id-${key}`, pluginKey: key, status: "installed" };
      installedPlugins.push(rec);
      return Response.json(rec, { status: 201 });
    }
    if (pathname.endsWith("/enable") && method === "POST") {
      const p = installedPlugins.find((x) => pathname.includes(x.id));
      if (p) p.status = "ready";
      return Response.json({ ok: true });
    }
    if (pathname === "/api/plugins/zhimai.plugin-org/actions/admin-bootstrap") {
      return Response.json({ data: { companyId, userId: "owner-1", status: "active" } });
    }
    if (pathname === `/api/companies/${companyId}/tools/gallery`) {
      return Response.json([
        { slug: "plugin:paperclipai.plugin-llm-wiki:default", plugin: { pluginKey: "paperclipai.plugin-llm-wiki" } },
        { slug: "plugin:zhimai.plugin-org:default", plugin: { pluginKey: "zhimai.plugin-org" } },
      ]);
    }
    if (pathname === `/api/companies/${companyId}/tools/apps/connect`) {
      return Response.json({
        connectionId: `conn-${body.galleryKey}`,
        catalog: [{ id: "tool-1", status: "active" }, { id: "tool-2", status: "active" }],
      }, { status: 201 });
    }
    if (pathname.includes("/tools/apps/") && pathname.endsWith("/finish")) {
      assert.equal(body.access, "all_agents");
      assert.deepEqual(body.enabledCatalogEntryIds, ["tool-1", "tool-2"]);
      return Response.json({ profile: { id: "prof-1" } });
    }
    if (pathname === `/api/plugins/paperclipai.plugin-llm-wiki/companies/${companyId}/local-folders/wiki-root` && method === "PUT") {
      assert.equal(body.path, "/data/wiki-root");
      assert.equal(body.access, "readWrite");
      return Response.json({ folderKey: "wiki-root", status: "configured", path: body.path });
    }
    if (pathname === "/api/plugins/paperclipai.plugin-llm-wiki/actions/enable-paperclip-distillation-active-projects") {
      return Response.json({ data: { enabledCount: 2 } });
    }
    return new Response("not found", { status: 404 });
  };

  const receipt = await bootstrapOrganization(
    {
      url: "https://org.example.com",
      companyId,
      token: "pcp_board_test",
      wikiPath: "/app/packages/plugins/plugin-llm-wiki",
      wikiRoot: "/data/wiki-root",
      orgPath: "/app/packages/plugins/plugin-zhimai-org",
      enableWikiDistillation: true,
      waitTimeoutMs: 5000,
    },
    mockFetch,
  );

  assert.equal(receipt.ok, true);
  assert.equal(receipt.plugins.length, 2);
  assert.equal(receipt.connectors.length, 2);
  assert.equal(receipt.connectors[0].enabledToolCount, 2);
  assert.equal(receipt.adminBootstrap.userId, "owner-1");
  assert.equal(receipt.wikiRoot.status, "configured");
  assert.equal(receipt.wikiDistillation.enabledCount, 2);
});

test("runHaohuMigration applies idempotently and reconciles 5 flows/76 steps, 9 roles, Feishu grants, and deduplicated memories", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "haohu-mig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifestPath = path.join(dir, "manifest.json");
  writeFileSync(
    manifestPath,
    JSON.stringify({
      memberRoles: [{ userId: "user-ops", roleKey: "ops" }],
      feishuSources: [
        { sourceKey: "policy-public", sourceType: "docx", title: "公共手册", token: "dox1", grants: [], syncToWiki: true },
        { sourceKey: "finance-acl", sourceType: "bitable", title: "财务台账", token: "bit1", grants: ["finance"], syncToWiki: false },
      ],
      memories: [
        { scene: "return", roleKey: "care", summary: "生鲜破损优先核验照片后直退", rationale: "降低二次客诉" },
      ],
    }),
  );

  const companyId = "22222222-2222-4222-8222-222222222222";
  const state = {
    definitions: [],
    identities: [],
    memberRoles: [],
    feishuSources: [],
    memories: [],
  };

  const mockFetch = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : {};
    const params = body.params ?? {};

    if (pathname === `/api/companies/${companyId}/agents`) {
      return Response.json([{ id: "agent-ops-1", name: "经营统筹", role: "ops", status: "active" }]);
    }
    if (pathname.endsWith("/data/flows")) {
      return Response.json({ data: { definitions: state.definitions, cases: [] } });
    }
    if (pathname.endsWith("/data/governance")) {
      return Response.json({
        data: {
          admins: [{ userId: "owner-1", role: "admin", status: "active", handedOverTo: null }],
          identities: state.identities,
          memberRoles: state.memberRoles,
          feishuSources: state.feishuSources,
        },
      });
    }
    if (pathname.endsWith("/data/memories")) {
      return Response.json({ data: state.memories });
    }
    if (pathname.endsWith("/actions/flow-install")) {
      state.definitions = params.plans.map((p) => ({
        id: `def-${p.scene}`,
        scene: p.scene,
        version: params.version,
        name: p.name,
        stepCount: p.steps.length,
        enabled: true,
      }));
      return Response.json({ data: { installed: state.definitions.length } });
    }
    if (pathname.endsWith("/actions/identity-register")) {
      const idx = state.identities.findIndex((i) => i.roleKey === params.roleKey);
      const rec = { id: `id-${params.roleKey}`, roleKey: params.roleKey, displayName: params.displayName, agentId: params.agentId ?? null, status: "active" };
      if (idx >= 0) state.identities[idx] = rec;
      else state.identities.push(rec);
      return Response.json({ data: rec });
    }
    if (pathname.endsWith("/actions/member-role-set")) {
      state.memberRoles.push({ userId: params.userId, roleKey: params.roleKey, status: "active", grantedBy: "owner-1", updatedAt: "" });
      return Response.json({ data: { ok: true } });
    }
    if (pathname.endsWith("/actions/feishu-connect")) {
      const idx = state.feishuSources.findIndex((s) => s.sourceKey === params.sourceKey);
      const rec = { id: `fs-${params.sourceKey}`, ...params, rev: 1, leaseUntilMs: Date.now() + 60_000 };
      if (idx >= 0) state.feishuSources[idx] = rec;
      else state.feishuSources.push(rec);
      return Response.json({ data: rec });
    }
    if (pathname.endsWith("/actions/memory-record")) {
      state.memories.push({ id: `mem-${state.memories.length + 1}`, ...params, status: "active" });
      return Response.json({ data: { ok: true } });
    }
    return new Response("not found", { status: 404 });
  };

  // Dry-run first
  const dry = await runHaohuMigration(
    {
      url: "https://org.example.com",
      companyId,
      token: "pcp_board_test",
      catalogPath: REAL_HAOHU_CATALOG,
      manifestPath,
      apply: false,
    },
    mockFetch,
  );
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.plan.flowCount, 5);
  assert.equal(dry.plan.totalSteps, 76);
  assert.equal(dry.plan.roleCount, 9);
  assert.equal(dry.plan.boundRoleCount, 1);
  assert.equal(dry.plan.feishuRestrictedCount, 1);
  assert.equal(state.definitions.length, 0);

  // First apply
  const first = await runHaohuMigration(
    {
      url: "https://org.example.com",
      companyId,
      token: "pcp_board_test",
      catalogPath: REAL_HAOHU_CATALOG,
      manifestPath,
      apply: true,
    },
    mockFetch,
  );
  assert.equal(first.ok, true);
  assert.equal(first.reconciliation.actualFlowsForVersion, 5);
  assert.equal(first.reconciliation.actualStepsForVersion, 76);
  assert.equal(first.reconciliation.actualIdentities, 9);
  assert.equal(first.applied.memoriesRecorded, 1);

  // Second apply (idempotency check: memories must not duplicate!)
  const second = await runHaohuMigration(
    {
      url: "https://org.example.com",
      companyId,
      token: "pcp_board_test",
      catalogPath: REAL_HAOHU_CATALOG,
      manifestPath,
      apply: true,
    },
    mockFetch,
  );
  assert.equal(second.ok, true);
  assert.equal(second.applied.memoriesRecorded, 0);
  assert.equal(state.memories.length, 1);
});
