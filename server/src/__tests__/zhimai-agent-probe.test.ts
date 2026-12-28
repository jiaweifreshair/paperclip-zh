import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

// Opt in with ZHIMAI_AGENT_PROBE=1 and a freshly migrated, disposable PostgreSQL
// database named zhimai_<12 random hex digits>_test on IPv4 loopback, e.g.
// ZHIMAI_AGENT_PROBE=1 pnpm exec vitest run --disableConsoleIntercept src/__tests__/zhimai-agent-probe.test.ts
// from the server package with PAPERCLIP_TOOL_REVIEW_TEST_DATABASE_URL set. A local
// model driver reads SKILL.md, keeps session.json private, calls /api/plugins/tools
// and /api/plugins/tools/execute, then POSTs /done with the same bearer token.
// No model is contacted by this test. The audit omits credentials and content.
it.runIf(process.env.ZHIMAI_AGENT_PROBE === "1")(
  "serves a temporary Zhimai agent to an external test driver",
  async () => {
    const { resolveExternalTestDatabaseUrl } = await import("./helpers/external-test-database.js");
    const url = resolveExternalTestDatabaseUrl("PAPERCLIP_TOOL_REVIEW_TEST_DATABASE_URL");
    if (!url || !/^postgres(?:ql)?:\/\/[^/@]+@127\.0\.0\.1:\d+\/zhimai_[a-f0-9]{12}_test$/.test(url)) {
      throw new Error("Use a fresh disposable zhimai_<12 random hex digits>_test database on 127.0.0.1");
    }
    const { companies, createDb, plugins, toolInvocations } = await import("@paperclipai/db");
    const { createZhimaiAgentFixture, grantedTools } = await import("./fixtures/zhimai-agent.js");
    const { asc, eq } = await import("drizzle-orm");
    const db = createDb(url);
    const dir = await mkdtemp(join(tmpdir(), "zhimai-agent-probe-"));
    const wikiRoot = await mkdtemp(join(dir, "wiki-"));
    const sessionFile = join(dir, "session.json");
    const server = createServer();
    try {
      expect(await db.select({ id: companies.id }).from(companies).limit(1)).toEqual([]);
      expect(await db.select({ id: plugins.id }).from(plugins).limit(1)).toEqual([]);
      const { app, token, runContext, runtimeSkills, grant, saveSource, successfulAgentTools } =
        await createZhimaiAgentFixture(db, wikiRoot);
      await grant();
      const original = await saveSource({
        title: "验收样品",
        body: "商品编号：SKU-123\n名称：旧杯\n订单号：TEST-100",
        grants: [],
      });
      await saveSource({
        sourceId: original.id,
        expectedRev: original.rev,
        title: "验收样品",
        body: "商品编号：SKU-123\n名称：测试杯\n订单号：TEST-100",
        grants: [],
      });
      const done = new Promise<void>((resolve) => {
        server.on("request", (req, res) => {
          if (req.headers.authorization !== "Bearer " + token) {
            res.writeHead(401).end();
            return;
          }
          if (req.method === "POST" && req.url === "/done") {
            res.end("ok");
            resolve();
            return;
          }
          if (
            (req.method === "GET" && req.url === "/api/plugins/tools") ||
            (req.method === "POST" && req.url === "/api/plugins/tools/execute")
          ) {
            app(req, res);
            return;
          }
          res.writeHead(404).end();
        });
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("No HTTP port");
      const baseUrl = "http://127.0.0.1:" + addr.port;
      expect(runtimeSkills).toMatchObject([
        { key: "plugin/paperclipai-plugin-llm-wiki/wiki-query", sourceStatus: "available" },
      ]);
      const skill = await readFile(join(runtimeSkills[0]!.source, "SKILL.md"));
      await writeFile(join(dir, "SKILL.md"), skill, { mode: 0o600 });
      await writeFile(sessionFile, JSON.stringify({ baseUrl, token, ...runContext, runContext }), { mode: 0o600 });
      console.info(`Zhimai agent temporary session directory: ${dir}`);
      await Promise.race([
        done,
        once(AbortSignal.timeout(20 * 60_000), "abort").then(() => {
          throw new Error("Timed out waiting for local driver to POST /done");
        }),
      ]);
      const audit = await db
        .select({
          toolName: toolInvocations.toolName,
          policyDecision: toolInvocations.policyDecision,
          status: toolInvocations.status,
        })
        .from(toolInvocations)
        .where(eq(toolInvocations.runId, runContext.runId))
        .orderBy(asc(toolInvocations.createdAt));
      await writeFile(join(dir, "audit.json"), JSON.stringify(audit, null, 2), { mode: 0o600 });
      expect(successfulAgentTools).toEqual(new Set(grantedTools));
      expect(
        new Set(
          audit
            .filter((row) => row.status === "succeeded" && row.policyDecision === "allow")
            .map((row) => row.toolName),
        ),
      ).toEqual(new Set(grantedTools));
    } finally {
      server.close();
      server.closeAllConnections();
      vi.unstubAllEnvs();
      await rm(sessionFile, { force: true });
      await rm(wikiRoot, { recursive: true, force: true });
      await db.$client.end({ timeout: 1 });
    }
  },
  21 * 60_000,
);
