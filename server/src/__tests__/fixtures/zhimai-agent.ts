import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import express from "express";
import { agents, companyMemberships, plugins, toolPolicies, type Db } from "@paperclipai/db";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import type { PaperclipPluginManifestV1, ToolRunContext } from "@paperclipai/plugin-sdk";
import { eq } from "drizzle-orm";
import { vi } from "vitest";
import orgManifest from "../../../../packages/plugins/plugin-zhimai-org/src/manifest.js";
import { createZhimaiOrgPlugin } from "../../../../packages/plugins/plugin-zhimai-org/src/worker.js";
import wikiManifest from "../../../../packages/plugins/plugin-llm-wiki/src/manifest.js";
import wikiPlugin from "../../../../packages/plugins/plugin-llm-wiki/src/worker.js";
import { createLocalAgentJwt } from "../../agent-auth-jwt.js";
import { actorMiddleware } from "../../middleware/auth.js";
import { errorHandler } from "../../middleware/error-handler.js";
import { pluginRoutes } from "../../routes/plugins.js";
import { companySkillService } from "../../services/company-skills.js";
import { withSkillActor } from "../../services/skill-access.js";
import { pluginDatabaseService } from "../../services/plugin-database.js";
import { pluginLoader } from "../../services/plugin-loader.js";
import { readPluginLocalFolderText, writePluginLocalFolderTextAtomic } from "../../services/plugin-local-folders.js";
import { pluginManagedSkillService } from "../../services/plugin-managed-skills.js";
import { createPluginToolDispatcher } from "../../services/plugin-tool-dispatcher.js";
import type { PluginWorkerManager } from "../../services/plugin-worker-manager.js";
import { grantLegacyPluginTools } from "../helpers/legacy-plugin-tools.js";
import { createRunFixture, createTestToolGatewayService } from "../helpers/tool-gateway-service-harness.js";

export const orgKey = orgManifest.id;
export const wikiKey = wikiManifest.id;
export const grantedTools = [
  ...["zhimai_source_list", "zhimai_source_read", "zhimai_entity_lookup"].map((name) => `${orgKey}:${name}`),
  ...["wiki_read_page", "wiki_search", "wiki_write_page", "wiki_update_index", "wiki_append_log"].map(
    (name) => `${wikiKey}:${name}`,
  ),
];

// Run handlers in-process via the SDK test harness. The HTTP gateway, agent JWT,
// policies, skill selection, database migrations, Wiki files and audits use production code.
export async function createZhimaiAgentFixture(db: Db, wikiRoot: string) {
  const { company, agent, run } = await createRunFixture(db);
  const companyId = company.id;
  const runContext = { companyId, agentId: agent.id, runId: run.id, projectId: "" };
  const workers = new Map<string, ReturnType<typeof createTestHarness>>();
  // The gateway audits an RPC that returns a ToolResult.error as a completed call.
  // Count application-level successes separately to avoid accepting a denied source read.
  const successfulAgentTools = new Set<string>();
  const workerManager = {
    isRunning: (id: string) => workers.has(id),
    call: async (
      id: string,
      method: string,
      input: { toolName: string; parameters: unknown; runContext: ToolRunContext },
    ) => {
      if (method !== "executeTool") throw new Error(`Unexpected RPC: ${method}`);
      const worker = workers.get(id)!;
      const result = await worker.executeTool(input.toolName, input.parameters, input.runContext);
      if (!result.error && input.runContext.agentId === agent.id && input.runContext.runId === run.id) {
        successfulAgentTools.add(`${worker.ctx.manifest.id}:${input.toolName}`);
      }
      return result;
    },
  } as unknown as PluginWorkerManager;
  const toolDispatcher = createPluginToolDispatcher({ workerManager });
  const database = pluginDatabaseService(db);

  async function install(manifest: PaperclipPluginManifestV1, directory: string) {
    const [plugin] = await db
      .insert(plugins)
      .values({
        pluginKey: manifest.id,
        packageName: directory,
        version: manifest.version,
        apiVersion: manifest.apiVersion,
        categories: manifest.categories,
        manifestJson: manifest,
        status: "ready",
        installOrder: workers.size + 1,
      })
      .onConflictDoUpdate({
        target: plugins.pluginKey,
        set: { version: manifest.version, manifestJson: manifest },
      })
      .returning({ id: plugins.id });
    const pluginId = plugin!.id;
    const root = resolve(import.meta.dirname, "../../../../packages/plugins", directory);
    await database.applyMigrations(pluginId, manifest, root);
    const harness = createTestHarness({ manifest, capabilities: manifest.capabilities });
    harness.ctx.db.namespace = await database.getRuntimeNamespace(pluginId);
    harness.ctx.db.query = (query, params) => database.query(pluginId, query, params);
    harness.ctx.db.execute = (query, params) => database.execute(pluginId, query, params);
    harness.ctx.db.executeAtomic = (writes) => database.executeAtomic(pluginId, writes);
    workers.set(pluginId, harness);
    toolDispatcher.registerPluginTools(manifest.id, manifest, pluginId);
    return { harness, pluginId };
  }

  const { harness: org } = await install(orgManifest, "plugin-zhimai-org");
  const { harness: wiki, pluginId } = await install(wikiManifest, "plugin-llm-wiki");
  const userId = randomUUID();
  org.seed({
    accessMembers: [
      {
        id: userId,
        companyId,
        principalId: userId,
        principalType: "user",
        status: "active",
        membershipRole: "admin",
        grants: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
  });
  await createZhimaiOrgPlugin().definition.setup(org.ctx);
  const admin = { actor: { type: "user" as const, userId, companyId } };
  await org.performAction("admin-bootstrap", { companyId, __hostBoardIsCompanyAdmin: true }, admin);
  wiki.ctx.localFolders.readText = async (id, key, path) => {
    if (id !== companyId || key !== "wiki-root") throw new Error("Unknown wiki root");
    return readPluginLocalFolderText(wikiRoot, path);
  };
  wiki.ctx.localFolders.writeTextAtomic = async (id, key, path, contents) => {
    if (id !== companyId || key !== "wiki-root") throw new Error("Unknown wiki root");
    await writePluginLocalFolderTextAtomic(wikiRoot, path, contents);
    return wiki.ctx.localFolders.status(id, key);
  };
  await wikiPlugin.definition.setup(wiki.ctx);
  await wiki.performAction("bootstrap-space", { companyId, wikiId: "default", spaceSlug: "default" });
  const skills = pluginManagedSkillService(db, { pluginId, pluginKey: wikiKey, manifest: wikiManifest });
  const { skill } = await skills.reconcile("wiki-query", companyId);
  if (!skill) throw new Error("Missing managed wiki-query skill");
  const [configured] = await db
    .update(agents)
    .set({ adapterConfig: { paperclipSkillSync: { desiredSkills: [skill.key] } } })
    .where(eq(agents.id, agent.id))
    .returning({ adapterConfig: agents.adapterConfig });
  await db.insert(companyMemberships).values({
    companyId,
    principalType: "agent",
    principalId: agent.id,
    membershipRole: "member",
  });
  const runtimeSkills = await withSkillActor({ type: "agent", source: "agent_jwt", agentId: agent.id, companyId }, () =>
    companySkillService(db).listRuntimeSkillEntries(companyId, {
      selectionConfig: configured!.adapterConfig,
      snapshotLatest: true,
    }),
  );

  const toolGateway = createTestToolGatewayService(db, { pluginToolDispatcher: toolDispatcher });
  vi.stubEnv("PAPERCLIP_AGENT_JWT_SECRET", randomUUID());
  const token = createLocalAgentJwt(agent.id, companyId, agent.adapterType, run.id, null);
  if (!token) throw new Error("Failed to issue test agent token");
  const app = express();
  app.use(express.json());
  app.use(actorMiddleware(db, { deploymentMode: "authenticated", resolveSession: async () => null }));
  app.use(
    "/api",
    pluginRoutes(db, pluginLoader(db), undefined, undefined, { toolDispatcher }, undefined, { toolGateway }),
  );
  app.use(errorHandler);
  async function grant() {
    await grantLegacyPluginTools(db, companyId, orgKey);
    await grantLegacyPluginTools(db, companyId, wikiKey);
    await db.insert(toolPolicies).values(
      grantedTools.map((toolName) => ({
        companyId,
        name: `Allow ${toolName}`,
        policyType: "allow" as const,
        selectors: { toolName },
      })),
    );
  }
  async function saveSource(params: Record<string, unknown>) {
    return org.performAction<{ id: string; rev: number; title: string; body: string }>(
      "source-save",
      { companyId, ...params },
      admin,
    );
  }
  return {
    app,
    token,
    runContext,
    skill,
    runtimeSkills,
    grant,
    saveSource,
    org,
    admin,
    toolDispatcher,
    successfulAgentTools,
  };
}
