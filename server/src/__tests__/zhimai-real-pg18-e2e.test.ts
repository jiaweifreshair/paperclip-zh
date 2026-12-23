import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import express from "express";
import { inject } from "light-my-request";
import { describe, expect, it, vi } from "vitest";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import type { PluginDatabaseClient } from "@paperclipai/plugin-sdk";
import { drizzle } from "drizzle-orm/postgres-js";
import { executeAtomicPluginWrites } from "../services/plugin-database.js";
import { publicMcpIngressRoutes } from "../routes/public-mcp.js";
import { createPluginMcpBridge } from "../services/public-mcp/plugin-tools.js";
import type { PluginToolDispatcher } from "../services/plugin-tool-dispatcher.js";
import type { McpPrincipal, PublicMcpOAuth } from "../services/public-mcp/oauth.js";
import manifest, { PLUGIN_ID } from "../../../packages/plugins/plugin-zhimai-org/src/manifest.js";
import { createZhimaiOrgPlugin } from "../../../packages/plugins/plugin-zhimai-org/src/worker.js";
import { acceptanceAssets, acceptancePack } from "../../../packages/plugins/plugin-zhimai-org/tests/acceptance-pack.js";
import { OrgGovernanceService } from "../../../packages/plugins/plugin-zhimai-org/src/org/governance.js";
import { BusinessEntityStore } from "../../../packages/plugins/plugin-zhimai-org/src/entities/store.js";
import { DecisionMemoryStore } from "../../../packages/plugins/plugin-zhimai-org/src/memory/decisions.js";
import { CompanyEventStream } from "../../../packages/plugins/plugin-zhimai-org/src/events/stream.js";
import { FlowEngine } from "../../../packages/plugins/plugin-zhimai-org/src/flows/engine.js";
import { FeishuSyncService } from "../../../packages/plugins/plugin-zhimai-org/src/feishu/sync.js";

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const PAPERCLIP_ROOT = path.resolve(import.meta.dirname, "../../..");
const PLUGIN_DIR = path.join(PAPERCLIP_ROOT, "packages/plugins/plugin-zhimai-org");
function pgClientDir(workDir: string) {
  if (process.env.ZHIMAI_PG18_TOOLS_DIR) return process.env.ZHIMAI_PG18_TOOLS_DIR;
  const linux = "/usr/lib/postgresql/18/bin";
  if (process.platform !== "linux") return path.join(ROOT, ".org-runtime/pg18/bin");
  if (existsSync(path.join(linux, "pg_dump")) && existsSync(path.join(linux, "pg_restore"))) return linux;

  // A clean Linux runner may only ship older clients. Share the temporary
  // cluster's Unix socket and dump directory with the matching PG18 clients.
  for (const command of ["pg_dump", "pg_restore"]) {
    writeFileSync(path.join(workDir, command), `#!/bin/sh
set -eu
root=$(dirname "$0")
exec docker run --rm --network none --user "$(id -u):$(id -g)" \
  -v "$root:$root" -e PGHOST -e PGUSER -e PGPORT -e PGDATABASE \
  --entrypoint ${command} postgres:18-alpine "$@"
`, { mode: 0o700 });
  }
  return workDir;
}
const NAMESPACE = "plugin_zhimai_org_52870edbee";

type SqlClient = ReturnType<typeof drizzle>["$client"] & {
  unsafe: (query: string, params?: unknown[]) => Promise<Array<Record<string, unknown>> & { count?: number }>;
  end: (opts?: { timeout?: number }) => Promise<void>;
};
const postgresDriver = createRequire(path.join(PAPERCLIP_ROOT, "packages/db/package.json"))("postgres") as (
  opts: Record<string, unknown>,
) => SqlClient;

function findEmbeddedPgBin(): string {
  const pnpmDir = path.join(PAPERCLIP_ROOT, "node_modules/.pnpm");
  const entry = readdirSync(pnpmDir).find((d) => d.startsWith(`@embedded-postgres+${process.platform}-${process.arch}@18.`));
  if (!entry) throw new Error("Embedded postgres binaries not found in node_modules/.pnpm");
  const scopeDir = path.join(pnpmDir, entry, "node_modules/@embedded-postgres");
  const pkg = readdirSync(scopeDir)[0]!;
  return path.join(scopeDir, pkg, "native/bin");
}

async function startTempPgCluster(pgBin: string, clusterDir: string) {
  const dataDir = path.join(clusterDir, "data");
  const sockDir = path.join(clusterDir, "sock");
  const logFile = path.join(clusterDir, "postgres.log");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(sockDir, { recursive: true, mode: 0o700 });

  await execFileAsync(path.join(pgBin, "initdb"), [
    "-D", dataDir,
    "-U", "paperclip",
    "--auth=trust",
    "--encoding=UTF8",
    "--no-locale",
  ]);
  await execFileAsync(path.join(pgBin, "pg_ctl"), [
    "-D", dataDir,
    "-l", logFile,
    "-o", `-k ${sockDir} -c listen_addresses='' -c shared_buffers=32MB -c max_connections=20`,
    "-w",
    "start",
  ]);

  const sql = postgresDriver({
    host: sockDir,
    port: 5432,
    username: "paperclip",
    database: "postgres",
    max: 4,
  });

  return {
    sockDir,
    dataDir,
    sql,
    async stop() {
      await sql.end({ timeout: 3 }).catch(() => {});
      await execFileAsync(path.join(pgBin, "pg_ctl"), ["-D", dataDir, "-m", "immediate", "-w", "stop"]).catch(
        () => {},
      );
    },
  };
}

function wireRealPostgresToContext(
  ctx: { db: Pick<PluginDatabaseClient, "namespace" | "execute" | "executeAtomic"> & { query: unknown } },
  sql: SqlClient,
) {
  ctx.db.namespace = NAMESPACE;
  ctx.db.query = async (queryText: string, params: unknown[] = []) => {
    const rows = await sql.unsafe(queryText, params as never[]);
    return [...rows];
  };
  ctx.db.execute = async (queryText: string, params: unknown[] = []) => {
    const result = await sql.unsafe(queryText, params as never[]);
    return { rowCount: Number(result.count ?? 0) };
  };
  // Share the real connection and the production transaction/SQL validator.
  const db = drizzle(sql);
  ctx.db.executeAtomic = (writes) => executeAtomicPluginWrites(db, NAMESPACE, writes);
}

describe("REAL PostgreSQL 18 Closed-Loop Proof (Stages 1-6 + Real pg_dump/pg_restore + Real OAuth /mcp)", () => {
  it(
    "executes real 001+002 migrations, all 6 stages, 5 Haohu flows over OAuth /mcp, and real pg_dump -> encrypted offsite -> blank PG18 pg_restore",
    async () => {
      const pgBin = findEmbeddedPgBin();
      const workDir = path.join(os.tmpdir(), `zm-pg18-${randomBytes(4).toString("hex")}`);
      mkdirSync(workDir, { recursive: true, mode: 0o700 });

      const primary = await startTempPgCluster(pgBin, path.join(workDir, "pg-primary"));
      let blankRestored: Awaited<ReturnType<typeof startTempPgCluster>> | null = null;

      try {
        // 1. Create minimal Paperclip core parent tables & execute REAL 001 + 002 plugin SQL migrations!
        await primary.sql.unsafe(`
          CREATE TABLE public.companies (id uuid PRIMARY KEY, name text NOT NULL);
          CREATE TABLE public.agents (id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id));
          CREATE TABLE public.issues (id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id));
          CREATE SCHEMA ${NAMESPACE};
        `);

        for (const mig of [
          "001_zhimai_org.sql",
          "002_org_governance_entities_memory_events.sql",
        ]) {
          const content = readFileSync(path.join(PLUGIN_DIR, "migrations", mig), "utf8");
          await primary.sql.unsafe(content);
        }

        const COMPANY_A = randomUUID();
        const COMPANY_B = randomUUID();
        await primary.sql.unsafe(
          `INSERT INTO public.companies (id, name) VALUES ($1, '皓湖电商'), ($2, '星云科技')`,
          [COMPANY_A, COMPANY_B],
        );

        // 2. Boot REAL @zhimai/plugin-org backed by REAL PostgreSQL 18 + REAL Paperclip OAuth /mcp route!
        let fakeNow = 1_700_000_000_000;
        let feishuBody = [
          "- 客户编号：CUST-REAL-01",
          "- 订单号：ORD-REAL-01",
          "- 商品编号：SKU-REAL-01",
          "- 场次编号：LIVE-REAL-01",
          "- 资质结论：主体资质完备",
          "- 历史回款：近三期准时回款",
          "- 在外余额：低风险敞口",
          "- 评级规则：A级标准准入",
        ].join("\n");

        const mockFeishuFetch = (async (url: string) => {
          if (url.includes("/tenant_access_token/internal")) {
            return new Response(JSON.stringify({ code: 0, tenant_access_token: "live_tok" }), { status: 200 });
          }
          return new Response(JSON.stringify({ code: 0, data: { content: feishuBody } }), { status: 200 });
        }) as unknown as typeof fetch;

        const harness = createTestHarness({ manifest, capabilities: manifest.capabilities });
        wireRealPostgresToContext(harness.ctx, primary.sql);
        harness.ctx.secrets.resolve = async () => "feishu-real-secret";
        const plugin = createZhimaiOrgPlugin({ fetchFn: mockFeishuFetch, now: () => fakeNow });
        await plugin.definition.setup(harness.ctx);

        // Expose plugin on Paperclip's REAL OAuth /mcp endpoint via PluginMcpBridge!
        const dispatcher = {
          listToolsForAgent: () =>
            (manifest.tools ?? []).map((t) => ({
              name: `${PLUGIN_ID}:${t.name}`,
              displayName: t.displayName,
              description: t.description,
              parametersSchema: t.parametersSchema,
              pluginId: "real-pg-plugin",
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

        const tokenPrincipalMap = new Map<
          string,
          { cid: string; userId: string; role: "owner" | "member" | "viewer"; scopes: string[] }
        >([
          [
            "token-company-a",
            {
              cid: COMPANY_A,
              userId: "founder-admin",
              role: "owner",
              scopes: ["paperclip:read", "paperclip:write", "paperclip:configure"],
            },
          ],
          [
            "token-company-a-member",
            {
              cid: COMPANY_A,
              userId: "regular-member",
              role: "member",
              scopes: ["paperclip:read", "paperclip:write"],
            },
          ],
          [
            "token-company-b",
            {
              cid: COMPANY_B,
              userId: "founder-b",
              role: "owner",
              scopes: ["paperclip:read", "paperclip:write", "paperclip:configure"],
            },
          ],
        ]);
        const oauth = {
          config: { origin: "http://127.0.0.1:3100", resource: "http://127.0.0.1:3100/mcp/paperclip" },
          assertEnabled: async () => {},
          authenticate: async (tok: string): Promise<McpPrincipal> => {
            const info = tokenPrincipalMap.get(tok);
            if (!info) throw new Error("unauthorized");
            return {
              grant: {
                id: `grant-${info.cid}-${info.userId}`,
                companyId: info.cid,
                userId: info.userId,
                scopes: info.scopes,
                purpose: "personal",
                resource: "http://127.0.0.1:3100/mcp/paperclip",
              } as McpPrincipal["grant"],
              actor: {
                type: "board",
                source: "mcp_oauth",
                userId: info.userId,
                companyIds: [info.cid],
                memberships: [{ companyId: info.cid, membershipRole: info.role, status: "active" }],
                isInstanceAdmin: false,
              } as McpPrincipal["actor"],
              company: { id: info.cid, name: info.cid === COMPANY_A ? "皓湖电商" : "星云科技", issuePrefix: "ZM", status: "active" },
            };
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

        let rpcId = 1;
        const mcpCall = async (token: string, toolName: string, args: Record<string, unknown>) => {
          const res = await inject(app, {
            method: "POST",
            url: "/mcp/paperclip",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
            },
            payload: JSON.stringify({
              jsonrpc: "2.0",
              id: rpcId++,
              method: "tools/call",
              params: { name: `plugin_zhimai_plugin-org__${toolName}`, arguments: args },
            }),
          });
          expect(res.statusCode).toBe(200);
          const body = res.json() as { result: { structuredContent: { outcome: string; data?: unknown; error?: string } } };
          return body.result.structuredContent;
        };

        // --- STAGE 2 (REAL PG18): Bootstrap first admin + Company AI identities + AuthZ + Admin handover ---
        const gov = new OrgGovernanceService(harness.ctx);
        const boot = await mcpCall("token-company-a", "zhimai_admin_bootstrap", {});
        expect(boot.outcome).toBe("ok");

        // Regular member CANNOT hijack admin handover!
        const memberHijack = await mcpCall("token-company-a-member", "zhimai_admin_handover", {
          fromUserId: "founder-admin",
          toUserId: "regular-member",
        });
        expect(memberHijack.outcome).toBe("rejected");

        const idReg = await mcpCall("token-company-a", "zhimai_org_identity_register", {
          roleKey: "ops",
          displayName: "运营总助",
        });
        expect(idReg.outcome).toBe("ok");

        const handover = await mcpCall("token-company-a", "zhimai_admin_handover", {
          fromUserId: "founder-admin",
          toUserId: "successor-admin",
        });
        expect(handover.outcome).toBe("ok");
        await expect(gov.assertActiveAdmin(COMPANY_A, "founder-admin")).rejects.toThrow();
        await expect(gov.assertActiveAdmin(COMPANY_A, "successor-admin")).resolves.toBeUndefined();

        // --- STAGE 4 (REAL PG18): Feishu sync -> 4D entities -> rev 2 update ---
        const connected = await mcpCall("token-company-a", "zhimai_feishu_connect", {
          sourceKey: "real-ledger",
          sourceType: "docx",
          title: "真实台账",
          token: "docx_real_1",
          appIdSecretRef: { type: "secret_ref", secretId: "app" },
          appSecretRef: { type: "secret_ref", secretId: "sec" },
          grants: ["ops", "risk"],
        });
        expect(connected.outcome).toBe("ok");
        const sourceId = (connected.data as { sourceId: string }).sourceId;

        fakeNow += 60_000;
        feishuBody = feishuBody.replace("A级标准准入", "S级最新准入");
        const syncedV2 = await mcpCall("token-company-a", "zhimai_feishu_sync", { sourceId });
        expect(syncedV2.outcome).toBe("ok");

        const entityLookup = await mcpCall("token-company-a", "zhimai_entity_lookup", {
          customer: "CUST-REAL-01",
          order: "ORD-REAL-01",
          product: "SKU-REAL-01",
          session: "LIVE-REAL-01",
        });
        expect(entityLookup.outcome).toBe("ok");
        expect((entityLookup.data as { mergedAttributes: Record<string, string> }).mergedAttributes.评级规则).toBe(
          "S级最新准入",
        );

        // --- STAGE 3 & 5 (REAL PG18): Install Haohu catalog -> Run ALL 5 formal flows + Restart Idempotency + Decision Memory ---
        const pack = acceptancePack();
        const installedA = await mcpCall("token-company-a", "zhimai_flow_install", {
          version: pack.version,
          plans: pack.plans,
        });
        expect(installedA.outcome).toBe("ok");

        // Verify crashed-worker orphaned `pending` idempotency lock (>5 min old) is cleanly reclaimed on REAL PG18!
        const staleStartHash = createHash("sha256")
          .update(
            JSON.stringify({
              action: "start",
              argsFingerprint: {
                scene: "admit",
                version: null,
                referenceSourceId: null,
                entityRefs: { customer: "CUST-REAL-01" },
                materials: null,
                inputText: null,
              },
            }),
          )
          .digest("hex");
        await primary.sql.unsafe(
          `INSERT INTO ${NAMESPACE}.flow_idempotency
           (company_id, idempotency_key, case_id, action, status, args_hash, result, created_at)
           VALUES ($1, $2, NULL, 'start', 'pending', $3, '{}'::jsonb, $4::timestamptz)`,
          [COMPANY_A, "pg18-restart-admit-1", staleStartHash, new Date(fakeNow - 10 * 60_000).toISOString()],
        );

        // Stage 3: Idempotent start reclaims stale pending lock + simulated server restart with fresh FlowEngine over REAL PG18!
        const startIdem = await mcpCall("token-company-a", "zhimai_flow_start", {
          scene: "admit",
          idempotencyKey: "pg18-restart-admit-1",
          entityRefs: { customer: "CUST-REAL-01" },
        });
        expect(startIdem.outcome).toBe("ok");
        const startedAdmitId = (startIdem.data as { case: { id: string } }).case.id;

        const freshEngineAfterRestart = new FlowEngine(harness.ctx, {
          entities: new BusinessEntityStore(harness.ctx, { now: () => fakeNow }),
          memories: new DecisionMemoryStore(harness.ctx),
          events: new CompanyEventStream(harness.ctx),
        });
        const replayed = await freshEngineAfterRestart.startCase(COMPANY_A, {
          scene: "admit",
          idempotencyKey: "pg18-restart-admit-1",
          entityRefs: { customer: "CUST-REAL-01" },
          auth: { isAdmin: true },
        });
        expect((replayed as { idempotentReplay?: boolean }).idempotentReplay).toBe(true);
        expect(replayed.case.id).toBe(startedAdmitId);

        // Drive all 5 Haohu formal flows to accepted delivery in REAL PostgreSQL 18!
        const fullMaterials: Record<string, string> = {
          指标定义卡: "2026Q4口径", 可比期明细: "基期对齐", 活动日历: "双十二",
          关联包裹: "PKG-1", 出库时间: "2026-12-20", 服务时限: "48h", 最新轨迹: "已签收", 收货反馈: "确认",
          请求账户: "ACCT-1", 到账账户: "ACCT-1", 请求金额分: "50000", 到账金额分: "50000",
          请求单号: "REQ-1", 回执原单号: "REQ-1", 充值流水: "TXN-1", 充值终态: "成功",
          账户: "ACCT-1", 币种: "CNY", 截止时点: "2026-12-23", 期初分: "10000", 充值分: "50000",
          消耗分: "20000", 净调整分: "0", 转出分: "0", 期末分: "40000",
          时段: "晚场", 基期: "上周晚场", 延迟分钟: "5", 最低样本: "100", 偏差阈值百分点: "3",
          本期漏斗: "10000,4000,2000,800,160", 基期漏斗: "10000,4200,2100,840,170",
          指标: "转化率", 本期值: "800", 基线值: "840", 绝对偏差阈值: "30", 样本量: "2000",
          分项贡献: "货盘:-25,流量:-15", 计划ID: "P1", 关联ID: "R1", 统计窗口: "7天",
          总流量: "1000", 自然: "400", 付费: "500", 其他: "100", 未知: "50", 重叠: "50",
          支付单号: "PAY-1", 退款号: "REF-1", 回执支付单号: "PAY-1", 回执退款号: "REF-1",
          核准分: "10000", 已退分: "10000", 渠道终态: "已到账", 入账凭证: "V1",
          期间: "2026-12", 税费口径: "含税", 实付分: "100000", 退款分: "10000", 补贴分: "5000",
          销售成本分: "45000", 变动费用分: "10000", 分摊版本: "v2", 未分摊分: "2000",
          退款成熟度: "T+15", 是否暂估: "否", 汇总口径: "全渠道", 总目标: "1000",
          渠道目标: "直播:600,货架:400", 商品: "SKU-1", 库存时点: "2026-12-23", 可售量: "500",
          独占配额: "直播:200,达人:100", 共享池: "150", 共同扣减规则: "按支付",
          规则版本: "V2", 优惠资格: "可用", 数量: "2", 单价分: "10000", 优惠分: "2000",
          运费分: "500", 实测分: "18500",
        };

        for (const scene of ["admit", "creative", "live", "return", "trade"]) {
          let viewRes = await mcpCall("token-company-a", "zhimai_flow_start", {
            scene,
            entityRefs: { customer: "CUST-REAL-01" },
            materials: fullMaterials,
          });
          expect(viewRes.outcome).toBe("ok");
          let view = viewRes.data as {
            case: { id: string; state: string; rev: number };
            currentStep: { code: string; options: string[] } | null;
          };
          if (scene === "creative") {
            expect(view.currentStep?.code).toBe("I04");
            const submission = {
              caseId: view.case.id, expectedRev: view.case.rev, action: "draft",
              draftText: "隔离测试的原片交接记录，供复验回滚及原请求重试。",
              idempotencyKey: "i04-atomic-retry",
            };
            const submit = () => mcpCall("token-company-a", "zhimai_flow_submit", submission);
            const inspect = async () => (await primary.sql.unsafe(
              `SELECT state, next_index, rev,
                 (SELECT count(*)::int FROM ${NAMESPACE}.flow_steps WHERE case_id = c.id) AS receipts,
                 (SELECT status FROM ${NAMESPACE}.flow_idempotency
                   WHERE company_id = c.company_id AND idempotency_key = $3) AS reservation
               FROM ${NAMESPACE}.flow_cases c WHERE company_id = $1 AND id = $2`,
              [COMPANY_A, view.case.id, submission.idempotencyKey],
            ))[0];
            const before = await inspect();
            await primary.sql.unsafe(
              `ALTER TABLE ${NAMESPACE}.flow_steps ADD CONSTRAINT reject_i04 CHECK (step_code <> 'I04') NOT VALID`,
            );
            try {
              expect((await submit()).outcome).toBe("rejected");
              expect(await inspect()).toEqual(before);
            } finally {
              await primary.sql.unsafe(`ALTER TABLE ${NAMESPACE}.flow_steps DROP CONSTRAINT reject_i04`);
            }
            const retry = await submit();
            expect(retry.outcome).toBe("ok");
            view = retry.data as typeof view;
            expect(view.currentStep?.code).toBe("I05");
            expect((await submit()).outcome).toBe("ok");
            expect(await inspect()).toMatchObject({ receipts: 1, reservation: "completed", rev: view.case.rev });
          }
          for (let stepGuard = 0; stepGuard < 40 && view.case.state !== "done"; stepGuard += 1) {
            if (view.case.state === "draft_pending") {
              viewRes = await mcpCall("token-company-a", "zhimai_flow_submit", {
                caseId: view.case.id,
                expectedRev: view.case.rev,
                action: "draft",
                draftText: `${view.currentStep!.code} 真实 PG18 脱敏起草交付完成。`,
              });
            } else {
              viewRes = await mcpCall("token-company-a", "zhimai_flow_submit", {
                caseId: view.case.id,
                expectedRev: view.case.rev,
                action: "confirm",
                decision: view.currentStep!.options[0]!,
                proof: `${view.currentStep!.code} 真实负责人核验通过。`,
              });
            }
            expect(viewRes.outcome).toBe("ok");
            view = viewRes.data as typeof view;
          }
          expect(view.case.state).toBe("done");
          const del = await mcpCall("token-company-a", "zhimai_flow_deliver", {
            caseId: view.case.id,
            expectedRev: view.case.rev,
            decision: "accept",
            proof: `${scene} 正式交付在真实 PostgreSQL 18 验收签收。`,
            actor: "successor-admin",
          });
          expect(del.outcome).toBe("ok");
        }

        const recalledA = await mcpCall("token-company-a", "zhimai_memory_recall", { limit: 20 });
        expect((recalledA.data as unknown[]).length).toBe(5);
        // P2 #13 regression on REAL PostgreSQL 18: SQL ILIKE query + non-integer limit (5.9) must succeed cleanly!
        const queriedA = await mcpCall("token-company-a", "zhimai_memory_recall", {
          query: "return 正式交付",
          limit: 5.9,
        });
        expect(queriedA.outcome).toBe("ok");
        expect((queriedA.data as unknown[]).length).toBe(1);

        // --- STAGE 6 (REAL PG18): Dual-company isolation over OAuth /mcp ---
        const companyBInstall = await mcpCall("token-company-b", "zhimai_flow_install", {
          version: "v1",
          plans: [
            {
              scene: "b-only",
              name: "星云独立流程",
              steps: [{ code: "B1", name: "起草", mode: "draft", role: "ops", roleName: "运营" }],
            },
          ],
        });
        expect(companyBInstall.outcome).toBe("ok");

        // Company B tries to spoof COMPANY_A's ID when polling events & recalling memories -> blocked / isolated!
        const bEvents = await mcpCall("token-company-b", "zhimai_events_poll", {
          companyId: COMPANY_A, // spoof attempt!
          afterSeq: 0,
        });
        const bEventList = (bEvents.data as { events: Array<{ companyId: string }> }).events;
        expect(bEventList.length).toBeGreaterThan(0);
        expect(bEventList.every((e) => e.companyId === COMPANY_B)).toBe(true);

        const bMemories = await mcpCall("token-company-b", "zhimai_memory_recall", {
          companyId: COMPANY_A, // spoof attempt!
        });
        expect((bMemories.data as unknown[]).length).toBe(0);

        // --- STAGE 1 (REAL PG18 pg_dump + /paperclip volume -> Encrypted Offsite -> Destroy Primary -> One-command Blank PG18 --apply-pg restore) ---
        const pgTools = pgClientDir(workDir);
        expect(existsSync(path.join(pgTools, "pg_dump"))).toBe(true);
        expect(existsSync(path.join(pgTools, "pg_restore"))).toBe(true);
        {
          const { createEncryptedSnapshot, restoreToBlankHost } = await import(
            path.join(PAPERCLIP_ROOT, "deploy/backup-restore.mjs")
          );
          const { stdout: pgDumpBuf } = await execFileAsync(
            path.join(pgTools, "pg_dump"),
            ["-h", primary.sockDir, "-p", "5432", "-U", "paperclip", "-Fc", "--no-acl", "--no-owner", "postgres"],
            { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
          );
          expect(pgDumpBuf.byteLength).toBeGreaterThan(1024);

          // Simulate Paperclip `/paperclip` volume containing secrets/master.key + LLM Wiki files!
          const paperclipVolDir = path.join(workDir, "paperclip-vol");
          mkdirSync(path.join(paperclipVolDir, "secrets"), { recursive: true, mode: 0o700 });
          mkdirSync(path.join(paperclipVolDir, "wiki/default/wiki"), { recursive: true, mode: 0o700 });
          const fakeSecretsKey = randomBytes(32).toString("base64");
          writeFileSync(path.join(paperclipVolDir, "secrets/master.key"), fakeSecretsKey, { mode: 0o600 });
          writeFileSync(
            path.join(paperclipVolDir, "wiki/default/wiki/index.md"),
            "# 皓湖公司 LLM Wiki\n- 退款核销口径\n",
          );

          const masterKey = randomBytes(32).toString("hex");
          const oldHostDir = path.join(workDir, "old-host-backups");
          const offsiteDir = path.join(workDir, "offsite-vault");
          const snap = await createEncryptedSnapshot({
            outDir: oldHostDir,
            offsiteDir,
            masterKey,
            pgSnapshot: pgDumpBuf,
            assetsDir: acceptanceAssets(workDir),
            paperclipDir: paperclipVolDir,
          });
          expect(snap.manifest.digests.hasSecretsMasterKey).toBe(true);
          expect(snap.manifest.digests.paperclipDataCount).toBe(2);

          // Destroy original host cluster, /paperclip volume, & original backups!
          await primary.stop();
          rmSync(path.join(workDir, "pg-primary"), { recursive: true, force: true });
          rmSync(oldHostDir, { recursive: true, force: true });
          rmSync(paperclipVolDir, { recursive: true, force: true });

          // Restore onto a brand-new blank PostgreSQL 18 cluster using ONLY offsite vault + masterKey + one-command applyPgUrl!
          blankRestored = await startTempPgCluster(pgBin, path.join(workDir, "pg-blank-restored"));
          const blankRestoreDir = path.join(workDir, "blank-host-restore");
          const restoredPaperclipVol = path.join(workDir, "blank-paperclip-vol");
          const blankPgUrl = `postgresql://paperclip@localhost:5432/postgres?host=${encodeURIComponent(blankRestored.sockDir)}`;
          const restored = await restoreToBlankHost({
            manifestPath: snap.offsiteManifestPath,
            targetDir: blankRestoreDir,
            paperclipTargetDir: restoredPaperclipVol,
            masterKey,
            applyPgUrl: blankPgUrl,
            pgRestoreBin: path.join(pgTools, "pg_restore"),
          });
          expect(restored.restoredAssetsCount).toBeGreaterThanOrEqual(20);
          expect(restored.pgApplied).toBe(true);
          expect(restored.hasSecretsMasterKey).toBe(true);
          expect(restored.restoredPaperclipCount).toBe(2);
          expect(readFileSync(path.join(restoredPaperclipVol, "secrets/master.key"), "utf8")).toBe(
            fakeSecretsKey,
          );
          expect(readFileSync(path.join(restoredPaperclipVol, "wiki/default/wiki/index.md"), "utf8")).toContain(
            "皓湖公司 LLM Wiki",
          );

          // Verify ALL tables & rows survived on the brand-new blank PG18 host!
          const [memCount] = await blankRestored.sql.unsafe(
            `SELECT count(*)::int AS c FROM ${NAMESPACE}.decision_memories WHERE company_id = $1`,
            [COMPANY_A],
          );
          const [entCount] = await blankRestored.sql.unsafe(
            `SELECT count(*)::int AS c FROM ${NAMESPACE}.business_entities WHERE company_id = $1`,
            [COMPANY_A],
          );
          const [caseCount] = await blankRestored.sql.unsafe(
            `SELECT count(*)::int AS c FROM ${NAMESPACE}.flow_cases WHERE company_id = $1`,
            [COMPANY_A],
          );
          const [adminRow] = await blankRestored.sql.unsafe(
            `SELECT status, handed_over_to FROM ${NAMESPACE}.org_admins WHERE company_id = $1 AND user_id = 'founder-admin'`,
            [COMPANY_A],
          );

          expect(memCount!.c).toBe(5);
          expect(entCount!.c).toBe(4);
          expect(caseCount!.c).toBe(6); // 1 admit restart-idempotency + 5 full formal flows
          expect(adminRow!.status).toBe("disabled");
          expect(adminRow!.handed_over_to).toBe("successor-admin");
        }
      } finally {
        await primary.stop().catch(() => {});
        if (blankRestored) await blankRestored.stop().catch(() => {});
        rmSync(workDir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
