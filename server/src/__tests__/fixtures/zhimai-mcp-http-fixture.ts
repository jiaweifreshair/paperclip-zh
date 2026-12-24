import http from "node:http";
import { fileURLToPath } from "node:url";
import { attachAtomicStore } from "../../../../packages/plugins/plugin-zhimai-org/tests/atomic-store.js";
import express from "express";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import { PUBLIC_MCP_PATH } from "@paperclipai/shared";
import { publicMcpIngressRoutes } from "../../routes/public-mcp.js";
import { createPluginMcpBridge } from "../../services/public-mcp/plugin-tools.js";
import type { PluginToolDispatcher } from "../../services/plugin-tool-dispatcher.js";
import type { McpPrincipal, PublicMcpOAuth } from "../../services/public-mcp/oauth.js";
import zhimaiManifest, { PLUGIN_ID } from "../../../../packages/plugins/plugin-zhimai-org/src/manifest.js";
import { createZhimaiOrgPlugin } from "../../../../packages/plugins/plugin-zhimai-org/src/worker.js";
import { loadHaohuCatalogPack } from "../../../../packages/plugins/plugin-zhimai-org/src/packs/haohu-loader.js";

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";
const TOKEN_A = "paperclip_oauth_access_company_a";
const TOKEN_B = "paperclip_oauth_access_company_b";

function createInMemoryPluginDb() {
  const rows = () => [] as Array<Record<string, unknown>>;
  const store = { defs: rows(), cases: rows(), steps: rows(), events: rows(), seq: 0 };

  return {
    store,
    async query(sql: string, params: unknown[] = []) {
      const q = sql.replace(/\s+/g, " ").trim();
      if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND scene = $2 AND version = $3")) {
        return store.defs.filter((r) => r.company_id === params[0] && r.scene === params[1] && r.version === params[2]);
      }
      if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND scene = $2 AND enabled = true")) {
        return store.defs.filter((r) => r.company_id === params[0] && r.scene === params[1] && r.enabled === true).slice(-1);
      }
      if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND id = $2")) {
        return store.defs.filter((r) => r.company_id === params[0] && r.id === params[1]);
      }
      if (q.includes(".flow_definitions")) return store.defs.filter((r) => r.company_id === params[0]);
      if (q.includes(".flow_cases") && q.includes("WHERE company_id = $1 AND id = $2")) {
        return store.cases.filter((r) => r.company_id === params[0] && r.id === params[1]);
      }
      if (q.includes(".flow_cases")) return store.cases.filter((r) => r.company_id === params[0]);
      if (q.includes(".flow_steps")) {
        return store.steps
          .filter((r) => r.company_id === params[0] && r.case_id === params[1])
          .sort((a, b) => Number(a.step_index) - Number(b.step_index));
      }
      if (q.includes(".company_events")) {
        const companyId = params[0];
        const afterSeq = Number(params[1] ?? 0);
        const limit = Number(params[params.length - 1] ?? 100);
        return store.events
          .filter((r) => r.company_id === companyId && Number(r.seq) > afterSeq)
          .slice(0, limit);
      }
      return [];
    },
    async execute(sql: string, params: unknown[] = []) {
      const q = sql.replace(/\s+/g, " ").trim();
      const now = new Date().toISOString();
      if (q.startsWith("INSERT INTO") && q.includes(".flow_definitions")) {
        store.defs.push({
          id: params[0], company_id: params[1], scene: params[2], version: params[3],
          name: params[4], detail: params[5], spec: params[6], enabled: true,
          require_source: false, rev: 1, created_at: now, updated_at: now,
        });
        return { rowCount: 1 };
      }
      if (q.startsWith("INSERT INTO") && q.includes(".flow_cases")) {
        store.cases.push({
          id: params[0], company_id: params[1], definition_id: params[2], scene: params[3],
          definition_version: params[4], name: params[5], state: "need", next_index: 0,
          materials: params[6], step_outputs: "{}", proofs: "[]",
          reference_source_id: params[7], reference_rev: params[8], linked_issue_id: params[9],
          active_approval_id: null, delivery: null, message: "", rev: 1, created_at: now, updated_at: now,
        });
        return { rowCount: 1 };
      }
      if (q.startsWith("UPDATE") && q.includes(".flow_cases")) {
        const target = store.cases.find(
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
        store.steps.push({
          id: params[0], company_id: params[1], case_id: params[2], step_index: params[3],
          step_code: params[4], role_key: params[5], kind: params[6], summary: params[7],
          structured_output: params[8], approval_id: params[9], run_id: params[10], created_at: now,
        });
        return { rowCount: 1 };
      }
      if (q.startsWith("INSERT INTO") && q.includes(".company_events")) {
        store.seq += 1;
        store.events.push({
          seq: store.seq, company_id: params[0], event_type: params[1],
          entity_type: params[2], entity_id: params[3],
          payload: params[4], created_at: now,
        });
        return { rowCount: 1 };
      }
      return { rowCount: 0 };
    },
  };
}

async function main() {
  const harness = createTestHarness({
    manifest: zhimaiManifest,
    capabilities: zhimaiManifest.capabilities,
  });
  const memDb = createInMemoryPluginDb();
  (harness.ctx.db as unknown as { query: unknown; execute: unknown }).query = memDb.query;
  (harness.ctx.db as unknown as { query: unknown; execute: unknown }).execute = memDb.execute;
  attachAtomicStore(harness.ctx.db, memDb.store);

  const plugin = createZhimaiOrgPlugin();
  await plugin.definition.setup(harness.ctx);

  const catalogPath = fileURLToPath(new URL("./zhimai-return.catalog.json", import.meta.url));
  const haohuPack = loadHaohuCatalogPack(catalogPath);

  const dispatcher = {
    listToolsForAgent: () =>
      (zhimaiManifest.tools ?? []).map((t) => ({
        name: `${PLUGIN_ID}:${t.name}`,
        displayName: t.displayName,
        description: t.description,
        parametersSchema: t.parametersSchema,
        pluginId: "plugin-zhimai-db-id",
      })),
    executeTool: async (
      namespacedName: string,
      params: unknown,
      runCtx: { companyId: string; agentId: string; runId: string; projectId: string },
    ) => {
      const bare = namespacedName.slice(PLUGIN_ID.length + 1);
      const result = await harness.executeTool(bare, params, runCtx);
      return { pluginId: PLUGIN_ID, toolName: bare, result };
    },
  } as unknown as PluginToolDispatcher;

  const app = express();
  app.use(express.json());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind ephemeral port");
  const origin = `http://127.0.0.1:${addr.port}`;
  const mcpUrl = `${origin}${PUBLIC_MCP_PATH}`;

  const tokenMap = new Map<string, string>([
    [TOKEN_A, COMPANY_A],
    [TOKEN_B, COMPANY_B],
  ]);

  let dcrCounter = 0;
  const oauth = {
    config: { origin, resource: mcpUrl },
    assertEnabled: async () => {},
    register: async (body: Record<string, unknown>) => {
      dcrCounter += 1;
      return {
        client_id: `pcmcp_client_${dcrCounter}`,
        client_name: String(body.client_name ?? "Nuphos"),
        redirect_uris: Array.isArray(body.redirect_uris) ? body.redirect_uris : [],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    },
    authenticate: async (token: string): Promise<McpPrincipal> => {
      const companyId = tokenMap.get(token);
      if (!companyId) throw new Error("unauthorized");
      return {
        grant: {
          id: `grant-${companyId}`,
          companyId,
          userId: `user-${companyId}`,
          scopes: ["paperclip:read", "paperclip:write", "paperclip:configure", "offline_access"],
          purpose: "personal",
          resource: mcpUrl,
        } as McpPrincipal["grant"],
        actor: {
          type: "board",
          source: "mcp_oauth",
          userId: `user-${companyId}`,
          companyIds: [companyId],
          memberships: [{ companyId, membershipRole: "owner", status: "active" }],
          isInstanceAdmin: false,
        } as McpPrincipal["actor"],
        company: {
          id: companyId,
          name: companyId === COMPANY_A ? "皓湖电商" : "星云科技",
          issuePrefix: "ZM",
          status: "active",
        },
      };
    },
  } as unknown as PublicMcpOAuth;

  app.use(
    publicMcpIngressRoutes(
      oauth,
      (async () => ({ outcome: "ok" })) as unknown as Parameters<typeof publicMcpIngressRoutes>[1],
      undefined,
      createPluginMcpBridge(dispatcher),
    ),
  );

  // Ready line consumed by the cross-repo Nuphos test runner.
  process.stdout.write(
    `${JSON.stringify({
      origin,
      mcpUrl,
      companyA: COMPANY_A,
      companyB: COMPANY_B,
      tokenA: TOKEN_A,
      tokenB: TOKEN_B,
      returnPlan: haohuPack.plans.find((p) => p.scene === "return"),
      packVersion: haohuPack.version,
    })}\n`,
  );

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
