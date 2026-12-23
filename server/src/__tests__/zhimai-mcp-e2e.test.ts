import { readFileSync } from "node:fs";
import path from "node:path";
import express from "express";
import { inject } from "light-my-request";
import { describe, expect, it, vi } from "vitest";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import { publicMcpIngressRoutes } from "../routes/public-mcp.js";
import { createPluginMcpBridge } from "../services/public-mcp/plugin-tools.js";
import {
  derivePluginDatabaseNamespace,
  validatePluginMigrationStatement,
} from "../services/plugin-database.js";
import { validateInstanceConfig } from "../services/plugin-config-validator.js";
import { extractSecretRefBindingsFromConfig } from "../services/plugin-secrets-handler.js";
import { createPluginEventBus } from "../services/plugin-event-bus.js";
import { buildHostServices } from "../services/plugin-host-services.js";
import { subscribeCompanyLiveEvents } from "../services/live-events.js";
import type { PluginToolDispatcher } from "../services/plugin-tool-dispatcher.js";
import type { McpPrincipal, PublicMcpOAuth } from "../services/public-mcp/oauth.js";
import zhimaiManifest, { PLUGIN_ID } from "../../../packages/plugins/plugin-zhimai-org/src/manifest.js";
import { createZhimaiOrgPlugin } from "../../../packages/plugins/plugin-zhimai-org/src/worker.js";
import { loadHaohuCatalogPack } from "../../../packages/plugins/plugin-zhimai-org/src/packs/haohu-loader.js";

const COMPANY_ID = "11111111-1111-4111-8111-111111111111";

function createInMemoryPluginDb() {
  const defs: Array<Record<string, unknown>> = [];
  const cases: Array<Record<string, unknown>> = [];
  const steps: Array<Record<string, unknown>> = [];

  return {
    async query(sql: string, params: unknown[] = []) {
      const q = sql.replace(/\s+/g, " ").trim();
      if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND scene = $2 AND version = $3")) {
        return defs.filter((r) => r.company_id === params[0] && r.scene === params[1] && r.version === params[2]);
      }
      if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND scene = $2 AND enabled = true")) {
        return defs.filter((r) => r.company_id === params[0] && r.scene === params[1] && r.enabled === true).slice(-1);
      }
      if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND id = $2")) {
        return defs.filter((r) => r.company_id === params[0] && r.id === params[1]);
      }
      if (q.includes(".flow_definitions")) return defs.filter((r) => r.company_id === params[0]);
      if (q.includes(".flow_cases") && q.includes("WHERE company_id = $1 AND id = $2")) {
        return cases.filter((r) => r.company_id === params[0] && r.id === params[1]);
      }
      if (q.includes(".flow_cases")) return cases.filter((r) => r.company_id === params[0]);
      if (q.includes(".flow_steps")) {
        return steps
          .filter((r) => r.company_id === params[0] && r.case_id === params[1])
          .sort((a, b) => Number(a.step_index) - Number(b.step_index));
      }
      return [];
    },
    async execute(sql: string, params: unknown[] = []) {
      const q = sql.replace(/\s+/g, " ").trim();
      const now = new Date().toISOString();
      if (q.startsWith("INSERT INTO") && q.includes(".flow_definitions")) {
        defs.push({
          id: params[0], company_id: params[1], scene: params[2], version: params[3],
          name: params[4], detail: params[5], spec: params[6], enabled: true,
          require_source: false, rev: 1, created_at: now, updated_at: now,
        });
        return { rowCount: 1 };
      }
      if (q.startsWith("INSERT INTO") && q.includes(".flow_cases")) {
        cases.push({
          id: params[0], company_id: params[1], definition_id: params[2], scene: params[3],
          definition_version: params[4], name: params[5], state: "need", next_index: 0,
          materials: params[6], step_outputs: "{}", proofs: "[]",
          reference_source_id: params[7], reference_rev: params[8], linked_issue_id: params[9],
          active_approval_id: null, delivery: null, message: "", rev: 1, created_at: now, updated_at: now,
        });
        return { rowCount: 1 };
      }
      if (q.startsWith("UPDATE") && q.includes(".flow_cases")) {
        const target = cases.find(
          (r) => r.company_id === params[9] && r.id === params[10] && Number(r.rev) === Number(params[11]),
        );
        if (!target) return { rowCount: 0 };
        target.state = params[0];
        target.next_index = params[1];
        target.materials = params[2];
        target.step_outputs = params[3];
        target.proofs = params[4];
        target.active_approval_id = params[5];
        target.manual_transfer = params[6];
        target.delivery = params[7];
        target.message = params[8];
        target.rev = Number(target.rev) + 1;
        target.updated_at = now;
        return { rowCount: 1 };
      }
      if (q.startsWith("INSERT INTO") && q.includes(".flow_steps")) {
        steps.push({
          id: params[0], company_id: params[1], case_id: params[2], step_index: params[3],
          step_code: params[4], role_key: params[5], kind: params[6], summary: params[7],
          structured_output: params[8], approval_id: params[9], run_id: params[10], created_at: now,
        });
        return { rowCount: 1 };
      }
      return { rowCount: 0 };
    },
  };
}

describe("Zhimai <-> Paperclip Native MCP E2E", () => {
  it("validates every SQL statement in 001 & 002 migrations against Paperclip's real migration validator", () => {
    const derived = derivePluginDatabaseNamespace(PLUGIN_ID, zhimaiManifest.database!.namespaceSlug);
    expect(derived).toBe("plugin_zhimai_org_52870edbee");
    const files = [
      "001_zhimai_org.sql",
      "002_org_governance_entities_memory_events.sql",
    ];
    let totalStatements = 0;
    for (const file of files) {
      const sqlFile = readFileSync(
        path.resolve(import.meta.dirname, `../../../packages/plugins/plugin-zhimai-org/migrations/${file}`),
        "utf8",
      );
      const statements = sqlFile
        .replace(/^--.*$/gm, "")
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      totalStatements += statements.length;
      for (const stmt of statements) {
        expect(() =>
          validatePluginMigrationStatement(stmt, derived, zhimaiManifest.database!.coreReadTables),
        ).not.toThrow();
      }
    }
    expect(totalStatements).toBe(17);

    // Also validate manifest.instanceConfigSchema against Paperclip's real config validator + secret ref extractor!
    const sampleConfig = {
      feishu: {
        region: "cn",
        appId: { type: "secret_ref", secretId: "11111111-1111-4111-8111-111111111111", version: "latest" },
        appSecret: { type: "secret_ref", secretId: "22222222-2222-4222-8222-222222222222", version: "latest" },
      },
    };
    const cfgValidation = validateInstanceConfig(sampleConfig, zhimaiManifest.instanceConfigSchema!);
    expect(cfgValidation.valid).toBe(true);
    const extracted = extractSecretRefBindingsFromConfig(
      sampleConfig,
      zhimaiManifest.instanceConfigSchema as Record<string, unknown>,
    );
    expect(extracted.map((e) => e.configPath).sort()).toEqual(["feishu.appId", "feishu.appSecret"]);
  });

  it("loads all 5 real Haohu flows from catalog.json and executes end-to-end over Paperclip OAuth /mcp", async () => {
    const harness = createTestHarness({
      manifest: zhimaiManifest,
      capabilities: zhimaiManifest.capabilities,
    });
    const memDb = createInMemoryPluginDb();
    (harness.ctx.db as unknown as { query: unknown; execute: unknown }).query = memDb.query;
    (harness.ctx.db as unknown as { query: unknown; execute: unknown }).execute = memDb.execute;
    harness.ctx.db.executeAtomic = async (writes) => {
      for (const write of writes) {
        const result = await memDb.execute(write.sql, write.params);
        if (result.rowCount !== 1) throw new Error("Unexpected fixture row count");
      }
    };

    const plugin = createZhimaiOrgPlugin();
    await plugin.definition.setup(harness.ctx);

    // Bridge real plugin harness through PluginToolDispatcher -> PublicMcpBridge -> /mcp HTTP route
    const dispatcher = {
      listToolsForAgent: () =>
        (zhimaiManifest.tools ?? []).map((t) => ({
          name: `${PLUGIN_ID}:${t.name}`,
          displayName: t.displayName,
          description: t.description,
          parametersSchema: t.parametersSchema,
          pluginId: "plugin-zhimai-db-id",
        })),
      executeTool: async (namespacedName: string, params: unknown, runCtx: { companyId: string; agentId: string; runId: string; projectId: string }) => {
        const bare = namespacedName.slice(PLUGIN_ID.length + 1);
        const result = await harness.executeTool(bare, params, runCtx);
        return { pluginId: PLUGIN_ID, toolName: bare, result };
      },
    } as unknown as PluginToolDispatcher;

    const principal: McpPrincipal = {
      grant: {
        id: "grant-nuphos-1",
        companyId: COMPANY_ID,
        userId: "owner-1",
        scopes: ["paperclip:read", "paperclip:write", "paperclip:configure"],
        purpose: "personal",
        resource: "http://127.0.0.1:3348/mcp/paperclip",
      } as McpPrincipal["grant"],
      actor: {
        type: "board",
        source: "mcp_oauth",
        userId: "owner-1",
        companyIds: [COMPANY_ID],
        memberships: [{ companyId: COMPANY_ID, membershipRole: "owner", status: "active" }],
        isInstanceAdmin: false,
      } as McpPrincipal["actor"],
      company: { id: COMPANY_ID, name: "三尾鱼", issuePrefix: "SWY", status: "active" },
    };
    const memberPrincipal: McpPrincipal = {
      ...principal,
      grant: {
        ...principal.grant,
        id: "grant-nuphos-member",
        userId: "member-1",
        scopes: ["paperclip:read", "paperclip:write"],
      },
      actor: {
        type: "board",
        source: "mcp_oauth",
        userId: "member-1",
        companyIds: [COMPANY_ID],
        memberships: [{ companyId: COMPANY_ID, membershipRole: "member", status: "active" }],
        isInstanceAdmin: false,
      } as McpPrincipal["actor"],
    };

    const oauth = {
      config: { origin: "http://127.0.0.1:3348", resource: "http://127.0.0.1:3348/mcp/paperclip" },
      assertEnabled: async () => {},
      authenticate: async (token: string) => {
        if (token === "nuphos-oauth-bearer") return principal;
        if (token === "nuphos-member-bearer") return memberPrincipal;
        throw new Error("unauthorized");
      },
    } as unknown as PublicMcpOAuth;

    const app = express();
    app.use(express.json());
    app.use(
      publicMcpIngressRoutes(
        oauth,
        vi.fn(async () => ({
          outcome: "rejected",
          error: "Unknown Paperclip operation.",
        })) as unknown as Parameters<typeof publicMcpIngressRoutes>[1],
        undefined,
        createPluginMcpBridge(dispatcher),
      ),
    );

    const mcpCall = async (
      id: number,
      method: string,
      params: Record<string, unknown>,
      bearer = "nuphos-oauth-bearer",
    ) => {
      const res = await inject(app, {
        method: "POST",
        url: "/mcp/paperclip",
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        payload: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      expect(res.statusCode).toBe(200);
      return res.json() as { result: Record<string, unknown> };
    };

    // P0-2 regression: Non-admin member cannot discover OR invoke admin tools (`zhimai_flow_install`, `zhimai_feishu_connect`)!
    const memberListed = await mcpCall(98, "tools/list", {}, "nuphos-member-bearer");
    const memberToolNames = (memberListed.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(memberToolNames).not.toContain("plugin_zhimai_plugin-org__zhimai_flow_install");
    expect(memberToolNames).not.toContain("plugin_zhimai_plugin-org__zhimai_feishu_connect");

    const memberBlockedInstall = await mcpCall(
      99,
      "tools/call",
      {
        name: "plugin_zhimai_plugin-org__zhimai_flow_install",
        arguments: { version: "v99", plans: [] },
      },
      "nuphos-member-bearer",
    );
    expect((memberBlockedInstall.result.structuredContent as { outcome: string }).outcome).toBe("rejected");

    // 1. Nuphos client discovers BOTH native Paperclip tools and Zhimai plugin tools over standard /mcp.
    const listed = await mcpCall(1, "tools/list", {});
    const names = (listed.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain("paperclip_list_skills");
    expect(names).toContain("paperclip_create_task");
    expect(names).toContain("plugin_zhimai_plugin-org__zhimai_flow_install");
    expect(names).toContain("plugin_zhimai_plugin-org__zhimai_feishu_sync");

    // 2. Load real Haohu catalog.json (all 5 scenes, 76 steps) and install via MCP!
    const catalogPath = path.resolve(import.meta.dirname, "../../../../皓湖电商运营/catalog.json");
    const pack = loadHaohuCatalogPack(catalogPath);
    expect(pack.plans).toHaveLength(5);

    const installed = await mcpCall(2, "tools/call", {
      name: "plugin_zhimai_plugin-org__zhimai_flow_install",
      arguments: { version: pack.version, plans: pack.plans },
    });
    const instContent = installed.result.structuredContent as { outcome: string; data: { installed: unknown[] } };
    expect(instContent.outcome).toBe("ok");
    expect(instContent.data.installed).toHaveLength(5);

    // 3. Start real Haohu `return` flow (N10 -> O01 -> O02[仅退款->O08] -> O08 -> O10 -> O09 -> R02 -> R10 -> R12 -> E03)!
    const started = await mcpCall(3, "tools/call", {
      name: "plugin_zhimai_plugin-org__zhimai_flow_start",
      arguments: {
        scene: "return",
        inputText: [
          "关联包裹=PKG-脱敏-01",
          "出库时间=2026-12-20",
          "服务时限=48h",
          "最新轨迹=已揽收异常",
          "收货反馈=客户申请仅退款",
        ].join("\n"),
      },
    });
    const startData = (started.result.structuredContent as { outcome: string; data: { case: { id: string; state: string; rev: number }; currentStep: { code: string } } }).data;
    expect(startData.case.state).toBe("draft_pending");
    expect(startData.currentStep.code).toBe("N10");

    // Advance N10 (draft) -> O01 (draft) -> O02 (gate with 仅退款 jumping cleanly to O08!)
    const afterN10 = await mcpCall(4, "tools/call", {
      name: "plugin_zhimai_plugin-org__zhimai_flow_submit",
      arguments: { caseId: startData.case.id, expectedRev: startData.case.rev, action: "draft", draftText: "N10 履约核查完成：包裹轨迹异常，建议进入售后判定。" },
    });
    const cN10 = (afterN10.result.structuredContent as { data: { case: { rev: number }; currentStep: { code: string } } }).data;
    expect(cN10.currentStep.code).toBe("O01");

    const afterO01 = await mcpCall(5, "tools/call", {
      name: "plugin_zhimai_plugin-org__zhimai_flow_submit",
      arguments: { caseId: startData.case.id, expectedRev: cN10.case.rev, action: "draft", draftText: "O01 售后初判：符合仅退款条件。" },
    });
    const cO01 = (afterO01.result.structuredContent as { data: { case: { state: string; rev: number }; currentStep: { code: string } } }).data;
    expect(cO01.case.state).toBe("review");
    expect(cO01.currentStep.code).toBe("O02");

    // Confirm O02 = 仅退款 -> declarative branch jumps directly to O08 (skipping O03..O06)!
    const afterO02 = await mcpCall(6, "tools/call", {
      name: "plugin_zhimai_plugin-org__zhimai_flow_submit",
      arguments: {
        caseId: startData.case.id,
        expectedRev: cO01.case.rev,
        action: "confirm",
        decision: "仅退款",
        proof: "客服主管核对物流停滞超过 72 小时，批准仅退款分支。",
      },
    });
    const cO02 = (afterO02.result.structuredContent as { data: { case: { state: string; rev: number }; currentStep: { code: string } } }).data;
    expect(cO02.case.state).toBe("review");
    expect(cO02.currentStep.code).toBe("O08");
  });

  it("bridges plugin events.emit onto company-scoped content-free plugin.ui.updated live events without leaking secrets", async () => {
    const bus = createPluginEventBus();
    const host = buildHostServices({} as never, "plugin-db-id", PLUGIN_ID, bus);
    const seenA: Array<{ type: string; companyId: string; payload: Record<string, unknown> }> = [];
    const seenB: Array<{ type: string; companyId: string; payload: Record<string, unknown> }> = [];
    const OTHER_COMPANY = "22222222-2222-4222-8222-222222222222";
    const unsubA = subscribeCompanyLiveEvents(COMPANY_ID, (ev) => seenA.push(ev));
    const unsubB = subscribeCompanyLiveEvents(OTHER_COMPANY, (ev) => seenB.push(ev));
    try {
      await host.events.emit({
        name: "flow.agent_woken",
        companyId: COMPANY_ID,
        payload: {
          entityType: "flow_case",
          entityId: "case-123",
          occurredAt: "2026-12-23T09:00:00.000Z",
          secretLeak: "DO_NOT_BROADCAST_OVER_WS",
        },
      });
      expect(seenA).toHaveLength(1);
      expect(seenA[0]).toMatchObject({
        companyId: COMPANY_ID,
        type: "plugin.ui.updated",
        payload: {
          pluginKey: PLUGIN_ID,
          eventName: "flow.agent_woken",
          entityType: "flow_case",
          entityId: "case-123",
          occurredAt: "2026-12-23T09:00:00.000Z",
        },
      });
      expect(JSON.stringify(seenA[0])).not.toContain("DO_NOT_BROADCAST_OVER_WS");
      expect(seenB).toHaveLength(0);

      // P2-1 regression: Wildcard `companyId: "*"` MUST NOT broadcast to global subscribers!
      await host.events.emit({
        name: "flow.wildcard_attempt",
        companyId: "*",
        payload: { entityType: "flow_case", entityId: "x" },
      });
      expect(seenA).toHaveLength(1);
    } finally {
      unsubA();
      unsubB();
      host.dispose();
    }
  });
});
