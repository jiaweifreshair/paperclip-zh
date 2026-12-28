import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, companies, companySecretVersions, createDb, plugins } from "@paperclipai/db";
import { createPluginBundlerPresets } from "@paperclipai/plugin-sdk/bundlers";
import { createApp } from "../app.js";
import { createPluginWorkerManager } from "../services/plugin-worker-manager.js";
import { secretService } from "../services/secrets.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import { createStorageService } from "../storage/service.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

// Use the live source and the plugin's own bundler. Do not touch the installed
// worker or depend on the presence of a prior dist build.
async function bundleOrganizationPlugin(directory: string) {
  const source = resolve(import.meta.dirname, "../../../packages/plugins/plugin-zhimai-org");
  const target = join(directory, "plugin-zhimai-org");
  const { build } = createRequire(join(source, "package.json"))("esbuild");
  const { worker, manifest } = createPluginBundlerPresets({ outdir: join(target, "dist"), sourcemap: false }).esbuild;
  await cp(join(source, "migrations"), join(target, "migrations"), { recursive: true });
  await cp(join(source, "package.json"), join(target, "package.json"));
  await Promise.all([worker, manifest].map(options => build({ ...options, absWorkingDir: source })));
}

const support = await getEmbeddedPostgresTestSupport({ localOnly: true });
describe.skipIf(!support.supported)("organization extensions on a disposable server", () => {
  const companyId = randomUUID();
  const agentId = randomUUID();
  const workers = createPluginWorkerManager();
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let app: Awaited<ReturnType<typeof createApp>>;
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "paperclip-extension-test-"));
    vi.stubEnv("PAPERCLIP_SECRETS_MASTER_KEY", undefined);
    vi.stubEnv("PAPERCLIP_SECRETS_MASTER_KEY_FILE", join(directory, "test.key"));
    database = await startEmbeddedPostgresTestDatabase("paperclip-extension-test-", { localOnly: true });
    db = createDb(database.connectionString);
    await db.insert(companies).values({ id: companyId, name: "Extension fixture", issuePrefix: "EXT" });
    await db.insert(agents).values({
      id: agentId, companyId, name: "Fixture agent", role: "engineer", status: "idle", adapterType: "process",
    });
    const catalog = join(directory, "catalog");
    await bundleOrganizationPlugin(catalog);
    app = await createApp(db, {
      uiMode: "none", bindHost: "127.0.0.1", serverPort: 0, allowedHostnames: ["127.0.0.1"],
      deploymentMode: "local_trusted", deploymentExposure: "private", authReady: true,
      companyDeletionEnabled: false, serverMetricsEnabled: false, announcements: { enabled: false, feedUrl: "" },
      localPluginDir: join(directory, "local-plugins"),
      pluginWorkerManager: workers, managedPluginAutoInstall: ["zhimai-org"], bundledPluginCatalogRoot: catalog,
      storageService: createStorageService(createLocalDiskStorageProvider(join(directory, "storage"))),
      decisionServiceOptions: { wakeOriginAgent: async () => null },
    });
    await app.locals.bundledPluginsStartup;
  }, 90_000);

  afterAll(async () => {
    try {
      await app?.locals.paperclipShutdown?.();
      await workers.stopAll();
      await db?.$client.end({ timeout: 1 });
    } finally {
      await database?.cleanup();
      vi.unstubAllEnvs();
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  });

  it("loads the organization worker, serves flows, stops on disable and serves again on enable", async () => {
    const [plugin] = await db.select().from(plugins).where(eq(plugins.pluginKey, "zhimai.plugin-org"));
    expect(plugin?.status).toBe("ready");
    expect(workers.isRunning(plugin!.id)).toBe(true);
    const entry = "/api/plugins/zhimai.plugin-org";
    const flows = () => request(app).post(entry + "/data/flows").send({ companyId, params: {} });
    const first = await flows().expect(200);
    expect(first.body.data).toMatchObject({ definitions: expect.any(Array), cases: [] });
    await request(app).post(entry + "/disable").send({ reason: "Test maintenance" }).expect(200);
    expect(workers.isRunning(plugin!.id)).toBe(false);
    expect((await flows().expect(502)).body.code).toBe("WORKER_UNAVAILABLE");
    await request(app).post(entry + "/enable").send({}).expect(200);
    expect(workers.isRunning(plugin!.id)).toBe(true);
    expect((await flows().expect(200)).body.data).toEqual(first.body.data);
  });

  it("creates an encrypted value, binds latest to the agent, rotates, audits without values and detaches on removal", async () => {
    const values = [`fixture-invalid-${randomUUID()}`, `fixture-invalid-${randomUUID()}`];
    const vault = `/api/companies/${companyId}/secrets`;
    const created = await request(app).post(vault).send({
      name: "Temporary test value", key: "FIXTURE_KEY", provider: "local_encrypted", value: values[0],
    }).expect(201);
    const secretId: string = created.body.id;
    const secretPath = "/api/secrets/" + secretId;
    const env = {
      FIXTURE_KEY: { type: "secret_ref" as const, secretId, version: "latest" as const },
      REGION: { type: "plain" as const, value: "local" },
    };
    const updated = await request(app).patch("/api/agents/" + agentId).send({ adapterConfig: { env } }).expect(200);
    const usage = await request(app).get(secretPath + "/usage").expect(200);
    expect(usage.body.bindings).toMatchObject([{ targetId: agentId, configPath: "env.FIXTURE_KEY" }]);
    const svc = secretService(db);
    const consume = async () => {
      const [agent] = await db.select().from(agents).where(eq(agents.id, agentId));
      const resolved = await svc.resolveEnvBindings(companyId, agent?.adapterConfig.env, {
        consumerType: "agent", consumerId: agentId, actorType: "agent", actorId: agentId,
      });
      expect([...resolved.secretKeys]).toEqual(["FIXTURE_KEY"]);
      expect(resolved.env.REGION).toBe("local");
      return resolved.env.FIXTURE_KEY;
    };
    // Compare booleans so failure output never includes plaintext.
    expect((await consume()) === values[0]).toBe(true);
    const rotated = await request(app).post(secretPath + "/rotate").send({ value: values[1] }).expect(200);
    expect(rotated.body.latestVersion).toBe(2);
    expect((await consume()) === values[1]).toBe(true);
    const audit = await request(app).get(secretPath + "/access-events").expect(200);
    expect(audit.body).toHaveLength(2);
    const versions = await db.select().from(companySecretVersions).where(eq(companySecretVersions.secretId, secretId));
    expect(versions).toHaveLength(2);
    const catalog = await request(app).get(vault).expect(200);
    await request(app).delete(secretPath).expect(200);
    expect(await svc.listBindings(companyId, secretId)).toHaveLength(0);
    const [agent] = await db.select().from(agents).where(eq(agents.id, agentId));
    expect(agent?.adapterConfig.env).toEqual({ REGION: env.REGION });
    const remaining = await request(app).get(vault).expect(200);
    expect(remaining.body.some((item: { id: string }) => item.id === secretId)).toBe(false);
    const records = JSON.stringify([created.body, updated.body, usage.body, rotated.body,
      audit.body, catalog.body, versions, await db.select().from(activityLog)]);
    expect(values.some(value => records.includes(value))).toBe(false);
  });

  it("returns a new agent API key once and records revocation without exposing the token in lists or activity", async () => {
    const path = `/api/agents/${agentId}/keys`;
    const created = await request(app).post(path).send({ name: "Temporary local test" }).expect(201);
    const { id, token } = created.body;
    expect(typeof token === "string" && token.length > 0).toBe(true);
    const listed = await request(app).get(path).expect(200);
    expect(listed.body).toMatchObject([{ id, revokedAt: null }]);
    await request(app).delete(path + "/" + id).expect(200);
    const revoked = await request(app).get(path).expect(200);
    expect(revoked.body).toMatchObject([{ id, revokedAt: expect.any(String) }]);
    const events = await db.select().from(activityLog).where(eq(activityLog.entityId, agentId));
    expect(events.map(event => event.action)).toEqual(expect.arrayContaining(["agent.key_created", "agent.key_revoked"]));
    expect(JSON.stringify([listed.body, revoked.body, events]).includes(token)).toBe(false);
  });
});
