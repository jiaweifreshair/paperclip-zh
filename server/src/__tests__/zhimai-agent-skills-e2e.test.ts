import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import request from "supertest";
import { expect, it } from "vitest";
import { companySkills, pluginManagedResources, toolInvocations } from "@paperclipai/db";
import { createPluginMcpBridge, toPublicMcpPluginToolName } from "../services/public-mcp/plugin-tools.js";
import type { McpPrincipal } from "../services/public-mcp/oauth.js";
import {
  describeToolGatewayEmbeddedPostgres,
  createToolGatewayDbHarness,
} from "./helpers/tool-gateway-service-harness.js";
import { createZhimaiAgentFixture, orgKey, wikiKey, grantedTools } from "./fixtures/zhimai-agent.js";

// test-budget:allow-standalone-db: applies both plugins' real migrations into a disposable DB.
describeToolGatewayEmbeddedPostgres("Zhimai and LLM Wiki through the agent tool gateway", () => {
  const h = createToolGatewayDbHarness();
  it("resolves a managed skill and uses authorized source and entity facts in a cited Wiki page", async () => {
    const db = h.db;
    const root = await mkdtemp(join(tmpdir(), "zhimai-wiki-"));
    let seededCompany: string | undefined;
    try {
      const { app, token, runContext, skill, runtimeSkills, grant, saveSource, toolDispatcher, successfulAgentTools } =
        await createZhimaiAgentFixture(db, root);
      const { companyId } = runContext;
      seededCompany = companyId;
      expect(skill.key).toBe("plugin/paperclipai-plugin-llm-wiki/wiki-query");
      expect(runtimeSkills).toMatchObject([{ key: skill.key, sourceStatus: "available" }]);
      expect((await readFile(join(runtimeSkills[0]!.source, "SKILL.md"), "utf8")).trim()).toBe(skill.markdown.trim());
      const list = () => request(app).get("/api/plugins/tools").auth(token, { type: "bearer" });
      const execute = (tool: string, parameters: Record<string, unknown>) =>
        request(app)
          .post("/api/plugins/tools/execute")
          .auth(token, { type: "bearer" })
          .send({ tool, parameters, runContext });
      const scope = { companyId, wikiId: "default", spaceSlug: "default" };
      const wiki = async (name: string, params: Record<string, unknown>) =>
        (await execute(`${wikiKey}:${name}`, { ...scope, ...params }).expect(200)).body.result;

      await request(app).get("/api/plugins/tools").expect(403);
      expect((await list().expect(200)).body).toEqual([]);
      await execute(`${wikiKey}:wiki_search`, { ...scope, query: "SKU" }).expect(404);
      await grant();
      const index = await wiki("wiki_read_page", { path: "wiki/index.md" });
      expect(index.content).toBeTruthy();
      const initial = await saveSource({ title: "样品草稿", body: "商品编号：SKU-101\n名称：旧杯", grants: [] });
      const source = await saveSource({
        sourceId: initial.id,
        expectedRev: initial.rev,
        title: "验收样品",
        body: "商品编号：SKU-123\n名称：测试杯\n订单号：TEST-100",
        grants: [],
      });
      expect(source.rev).toBe(initial.rev + 1);
      const restricted = await saveSource({
        title: "验收样品（受限）",
        body: "商品编号：SKU-PRIVATE\n名称：保密样品",
        grants: ["finance"],
      });
      expect((await list().expect(200)).body.map((t: { name: string }) => t.name).sort()).toEqual(
        [...grantedTools].sort(),
      );
      const org = async (name: string, params: Record<string, unknown>) =>
        (await execute(`${orgKey}:${name}`, params).expect(200)).body.result;
      const found = await org("zhimai_source_list", { query: "验收样品" });
      expect(found.data.sources).toMatchObject([{ id: source.id, title: source.title, rev: source.rev }]);
      const hidden = await org("zhimai_source_read", {
        sourceId: restricted.id,
        roleKey: "finance",
        __mcpCallerIsAdmin: true,
      });
      expect(hidden.error).toMatch(/not authorized/i);
      expect(hidden.data).toBeUndefined();
      const hiddenEntity = await org("zhimai_entity_lookup", { product: "SKU-PRIVATE", roleKey: "finance" });
      expect(hiddenEntity.error).toMatch(/not authorized/i);
      expect(hiddenEntity.data).toBeUndefined();
      const old = await org("zhimai_entity_lookup", { product: "SKU-101" });
      expect(old.data.entities).toEqual([]);
      const read = await org("zhimai_source_read", { sourceId: found.data.sources[0].id });
      expect(read.data).toMatchObject(source);
      const lookup = await org("zhimai_entity_lookup", { product: "SKU-123" });
      expect(lookup.data.entities).toMatchObject([
        { entityCode: "SKU-123", sourceId: source.id, sourceRev: source.rev },
      ]);
      const path = "wiki/synthesis/sku-123.md";
      const contents = `# ${lookup.data.entities[0].entityCode}\n\n${read.data.title}（${source.id}，v${source.rev}）`;
      const wrote = await wiki("wiki_write_page", { path, contents });
      expect(wrote.data.path).toBe(path);
      await wiki("wiki_update_index", {
        contents: index.content + "\n- [[wiki/synthesis/sku-123]]\n",
        expectedHash: index.data.hash,
      });
      await wiki("wiki_append_log", { entry: "query | filed synthesis for SKU-123" });
      const result = await wiki("wiki_search", { query: "SKU-123" });
      expect(result.data.results).toMatchObject([{ kind: "page", path }]);
      const page = await wiki("wiki_read_page", { path: result.data.results[0].path });
      expect(page.content).toBe(contents);
      expect(page.data.hash).toBe(wrote.data.hash);
      expect((await wiki("wiki_read_page", { path: "wiki/index.md" })).content).toContain("[[wiki/synthesis/sku-123]]");
      expect((await wiki("wiki_read_page", { path: "wiki/log.md" })).content).toContain(
        "query | filed synthesis for SKU-123",
      );
      // The OAuth bridge uses a board member's scopes, independently of the agent's grants.
      const bridge = createPluginMcpBridge(toolDispatcher);
      const viewer: McpPrincipal = {
        grant: { companyId, userId: "viewer", scopes: ["paperclip:read"] } as McpPrincipal["grant"],
        company: { id: companyId, name: "Test", issuePrefix: "T", status: "active" },
        actor: {
          type: "board",
          source: "mcp_oauth",
          userId: "viewer",
          companyIds: [companyId],
          memberships: [{ companyId, membershipRole: "viewer", status: "active" }],
        },
      };
      const mcpRead = toPublicMcpPluginToolName(`${wikiKey}:wiki_read_page`);
      const mcpWrite = toPublicMcpPluginToolName(`${wikiKey}:wiki_write_page`);
      expect(await bridge.callTool(viewer, mcpRead, { path, wikiId: "default" })).toMatchObject({
        outcome: "ok",
        data: { path, contents, hash: page.data.hash },
      });
      expect(await bridge.callTool(viewer, mcpWrite, { path, contents, wikiId: "default" })).toMatchObject({
        outcome: "rejected",
      });

      expect(successfulAgentTools).toEqual(new Set(grantedTools));
      const calls = await db.select().from(toolInvocations).where(eq(toolInvocations.runId, runContext.runId));
      expect(calls.every((row) => row.policyDecision === "allow")).toBe(true);
      expect(new Set(calls.map((row) => row.toolName))).toEqual(new Set(grantedTools));
    } finally {
      await rm(root, { recursive: true, force: true });
      if (seededCompany) {
        await db.delete(pluginManagedResources).where(eq(pluginManagedResources.companyId, seededCompany));
        await db.delete(companySkills).where(eq(companySkills.companyId, seededCompany));
      }
    }
  });
});
