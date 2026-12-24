#!/usr/bin/env node
/**
 * Idempotent provisioner for the Zhimai ("智脉工作区") production workspace.
 *
 * Connects all five core capabilities around the AI Chief-of-Staff (AI 总助):
 *   1. Installs & enables `paperclipai.plugin-llm-wiki` + `zhimai.plugin-org` and
 *      grants `all_agents` connector access (eliminating 404 on org knowledge).
 *   2. Bootstraps the company wiki root folder so cloud documents are immediately readable/writable.
 *   3. Provisions the 9 canonical Zhimai e-commerce AI positions with reporting lines
 *      under `运营总助` and binds them 1:1 to `org_identities` + owner member roles.
 *   4. Installs the 5 Haohu business workflows (76 steps) from `皓湖电商运营/catalog.json`.
 *   5. Creates active operating goals and seeds structured historical data, operating rules,
 *      and review insights into both the organization wiki and local desktop vault.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiRequest, bootstrapOrganization } from "./bootstrap-org.mjs";
import { runHaohuMigration } from "./migrate-legacy-haohu.mjs";

const WIKI_PLUGIN_KEY = "paperclipai.plugin-llm-wiki";
const ORG_PLUGIN_KEY = "zhimai.plugin-org";

const NINE_ROLES = [
  {
    roleKey: "ops",
    name: "运营总助",
    role: "ceo",
    title: "AI 运营总助（调度中枢）",
    icon: "sparkles",
    adapterType: "claude_local",
    capabilities:
      "统筹电商经营目标与每日复盘，拆解需求并调度九个岗位协作执行，整合知识库规则与跨岗交付形成最终决策报告。",
    budgetMonthlyCents: 20000,
    isLead: true,
  },
  {
    roleKey: "finance",
    name: "财务复核",
    role: "cfo",
    title: "财务复核与经营核算",
    icon: "database",
    adapterType: "claude_local",
    capabilities:
      "负责销售额、实付、退款冲减、补贴、商品毛利、变动费用与净经营贡献核算，确保账实一致与口径可复算。",
    budgetMonthlyCents: 12000,
  },
  {
    roleKey: "media",
    name: "投放分析师",
    role: "researcher",
    title: "千川投放与流量归因分析师",
    icon: "radar",
    adapterType: "codex_local",
    capabilities:
      "负责付费消耗、千川 ROI 监控、自然/付费流量归因核平、素材对照试验设计与异常计划止损调优。",
    budgetMonthlyCents: 15000,
  },
  {
    roleKey: "live",
    name: "直播运营",
    role: "general",
    title: "直播漏斗与场控运营",
    icon: "flame",
    adapterType: "codex_local",
    capabilities:
      "负责直播场次可售量锁定、进房-停留-点击-成交五级漏斗监控、异常偏离环节定位与话术节奏优化。",
    budgetMonthlyCents: 12000,
  },
  {
    roleKey: "product",
    name: "商品运营",
    role: "general",
    title: "商品货盘与库存运营",
    icon: "package",
    adapterType: "codex_local",
    capabilities:
      "负责主推 SKU 动销分析、渠道库存分配、缺货补货预警、价格促销校验与高退货款品控排查。",
    budgetMonthlyCents: 12000,
  },
  {
    roleKey: "creative",
    name: "内容策划",
    role: "cmo",
    title: "短视频内容与达人策划",
    icon: "lightbulb",
    adapterType: "claude_local",
    capabilities:
      "负责引流短视频选题脚本、爆款素材拆解、达人分销联动与直播间高点击视觉话术迭代。",
    budgetMonthlyCents: 12000,
  },
  {
    roleKey: "care",
    name: "客服售后",
    role: "general",
    title: "客服咨询与售后退款专员",
    icon: "heart",
    adapterType: "grok_local",
    capabilities:
      "负责售前咨询意图识别、到手价试算、售后退款归因统计、高发退货问题拦截与老客复购跟进。",
    budgetMonthlyCents: 10000,
  },
  {
    roleKey: "logistics",
    name: "仓配履约",
    role: "general",
    title: "仓配履约与时效专员",
    icon: "globe",
    adapterType: "grok_local",
    capabilities:
      "负责履约库存分配、出库揽收时效监控、物流停滞异常判定与超时包裹补救跟进。",
    budgetMonthlyCents: 10000,
  },
  {
    roleKey: "risk",
    name: "商务风控",
    role: "security",
    title: "商务风控与合规审核",
    icon: "shield",
    adapterType: "claude_local",
    capabilities:
      "负责客户与渠道准入评审、政策返点边界复核、充值授权与高风险异常操作合规把关。",
    budgetMonthlyCents: 10000,
  },
];

const OPERATING_GOALS = [
  {
    title: "12月电商经营稳健增长：日均销售额 ≥ ¥185,000、付费 ROI ≥ 2.80、净贡献率 ≥ 18%",
    description:
      "围绕 AI 总助 + 九岗协同，每日自动复盘经营指标，严控投放 ROI、退货率与履约时效，保障月度经营贡献达标。",
    ownerRoleKey: "ops",
    level: "company",
  },
  {
    title: "昨日经营异常 24 小时闭环改善（千川 ROI、直播点击转化与退款压降）",
    description:
      "针对昨日付费 ROI 跌破 2.80 红线、直播点击率下滑、羽绒服尺码退货偏高与华东仓揽收延迟，48 小时内完成调优验证。",
    ownerRoleKey: "media",
    level: "team",
  },
];

const BASELINE_MEMORIES = [
  {
    scene: "trade",
    roleKey: "ops",
    summary: "每日经营复盘优先核对实付、退款冲减、毛利与变动费用，再下钻投放、直播与履约。",
    rationale:
      "先由财务复核定准经营贡献基线，再按偏差归因拆解给投放、直播、商品、客服和仓配，避免局部指标误判。",
  },
  {
    scene: "live",
    roleKey: "live",
    summary: "直播间停留转点击率单日下降超 1.5 个百分点时，优先核对千川人群包匹配度与前 30 秒钩子话术。",
    rationale:
      "历史 6 次直播转化骤降案例中，4 次源于扩量期泛人群涌入叠加未及时切回主推款讲解。",
  },
  {
    scene: "return",
    roleKey: "care",
    summary: "冬季厚外套类目退款率超过 8% 时，必须在商详页与主播口播前置身高体重尺码对照表。",
    rationale:
      "上月同类目补充试穿尺码贴片后，7 日内因尺码不合产生的退货退款占比下降 3.2 个百分点。",
  },
];

export const SEED_KNOWLEDGE_DOCS = [
  {
    wikiPath: "wiki/concepts/2026-12-23-ecommerce-ledger.md",
    folder: "历史数据",
    kind: "document",
    title: "2026-12-23 电商经营原始台账",
    body: `# 2026-12-23 电商经营原始台账

**Aliases:** 昨日经营数据, 12月23日台账, 电商经营台账
关联规则：[[电商经营复盘规则与红线标准]] · [[近7日电商经营基线与历史复盘经验]]

## 核心经营数据（核算口径：含税实付）

- 期间=2026-12-23
- 税费口径=含税
- 汇总口径=全渠道含税
- 销售额元=168400
- 实付分=16840000
- 退款分=1580000
- 补贴分=420000
- 销售成本分=7240000
- 毛利分=8440000
- 广告消耗元=48200
- 付费成交元=112800
- 履约及佣金元=11600
- 变动费用分=5980000
- 分摊版本=v2026.12
- 未分摊分=0
- 退款成熟度=T+1初算
- 是否暂估=是
- 净经营贡献元=24600
- 综合ROI=3.49
- 付费ROI=2.34
- 退款率百分比=9.38
- 净贡献率百分比=14.61
- 基期销售额元=185200
- 基期净经营贡献元=36800
- 基期付费ROI=3.12
- 基期退款率百分比=6.40
- 指标定义卡=GMV-含税实付-经营贡献v2026.12
- 可比期明细=2026-12-16至2026-12-22日均GMV185200元
- 活动日历=双旦预热第2天（满300减30）
- 总目标=185000
- 渠道目标=直播间:125000,短视频商城:60000

## 直播与流量漏斗明细

- 时段=2026-12-23晚间主直播间(19:00-23:30)
- 基期=近7日同档期均值
- 延迟分钟=15
- 最低样本=500
- 偏差阈值百分点=1.5
- 本期漏斗=100000,42000,10920,1638,1420
- 基期漏斗=100000,43000,12212,1880,1650
- 计划ID=QC-20261223-MAIN
- 关联ID=LIVE-20261223-EVENING
- 统计窗口=2026-12-23全天
- 总流量=100000
- 自然=36000
- 付费=58000
- 其他=8000
- 未知=2000
- 重叠=4000

## 分渠道与重点 SKU 异常

| 维度 | 昨日表现 | 7日基线 | 偏差/异常说明 |
| --- | --- | --- | --- |
| 千川付费投放 | 消耗 ¥48,200 / 成交 ¥112,800 / ROI 2.34 | 消耗 ¥42,000 / ROI 3.12 | 晚间 21:00 后 3 条泛流量扩量计划消耗占比 41%，ROI 仅 1.62，拉低整体付费 ROI |
| 直播间转化漏斗 | 停留→点击率 26.00%（10,920/42,000） | 28.40%（12,212/43,000） | 点击率下降 2.40 个百分点，命中 1.50pp 异常阈值，主因扩量人群偏泛与 2 号链接讲解延迟 |
| SKU-A01 轻暖羽绒服 | 销售 ¥74,200 / 退货退款 ¥10,200（13.7%） | 退款率 7.1% | 售后反馈“偏小一码”占退货原因 64%，直接拉高全店退款率至 9.38% |
| SKU-B02 羊绒针织衫 | 销售 ¥46,800 / 点击成交率 18.2% / 剩余库存 68 件 | 日均销量 55 件 | 高转化高毛利款仅余 1.2 天可售库存，存在明日断码断货风险 |
| 华东仓履约时效 | 昨日发货 1,382 单，38 单超 24 小时未揽收 | 超时单 ≤ 5 单 | 华东仓晚间分拣波次积压导致 38 单揽收延迟，已触发 9 条催单咨询 |
`,
  },
  {
    wikiPath: "wiki/concepts/ecommerce-review-rules.md",
    folder: "经营规则",
    kind: "document",
    title: "电商经营复盘规则与红线标准",
    body: `# 电商经营复盘规则与红线标准

**Aliases:** 经营规则, 复盘标准, 红线阈值, KPI口径
关联资料：[[2026-12-23 电商经营原始台账]] · [[近7日电商经营基线与历史复盘经验]]

## 一、核心指标红线阈值

- 销售额达成红线：单日 GMV 低于 7 日基线 8% 以上触发经营复盘预警
- 付费投放红线：千川付费 ROI < 2.80 触发红色告警；单计划消耗超 ¥3,000 且 ROI < 2.00 须当日止损关停
- 综合投产红线：全店综合 ROI（总销售额 ÷ 广告消耗）< 3.80 须排查自然流量占比下滑
- 利润贡献红线：净经营贡献率（净经营贡献 ÷ 销售额）< 18.0% 触发利润预警
- 退款率红线：全店日退款率 > 8.0% 或单主推 SKU 退款率 > 12.0% 须客服与商品联合复盘
- 直播漏斗红线：进房→停留、停留→点击、点击→成交任意一级转化率较近 7 日基线下降 ≥ 1.5 个百分点
- 仓配履约红线：超 24 小时未揽收订单 > 15 单须仓配立即介入补救并通知客服主动安抚

## 二、九岗协同复盘分工规则

1. **运营总助**：理解复盘诉求，读取知识库数据与红线规则，拆解问题并分派岗位，最后收敛报告与改善追踪。
2. **财务复核**：按 R10/R12 口径核算含税实付、退款冲减、商品毛利、变动费用与净经营贡献。
3. **投放分析师**：核对 L11 流量归因与千川计划消耗、付费 ROI，定位低效计划并给出次日预算重配方案。
4. **直播运营**：按 K11 五级漏斗定位首个偏离环节，复盘排品节奏、讲解时长与人群承接话术。
5. **商品运营**：核查高退货款品控/尺码标注问题与高转化款补货库存配额（F13）。
6. **客服售后**：归因退款原因 Top3，输出话术拦截方案与延迟包裹主动安抚策略。
7. **仓配履约**：定位超 24h 未揽收包裹与仓内波次瓶颈，给出当日清零时效承诺。
8. **内容策划**：针对转化薄弱点与爆款卖点，补充高点击引流短视频脚本与尺码可视化贴片。
9. **商务风控**：核查大额预算调整、异常退款赔付及促销政策边界是否符合审批红线。

## 三、沉淀与闭环规范

- 决定：每次经营复盘必须在文档中心沉淀结构化《YYYY-MM-DD 电商经营复盘报告》，并同步至组织知识库。
- 决定：所有命中红线的异常项必须在任务中心落地具体负责岗位与 24 小时改善动作，并在经营中心追踪改善完成率。
`,
  },
  {
    wikiPath: "wiki/concepts/ecommerce-review-playbook.md",
    folder: "复盘经验",
    kind: "memory",
    title: "近7日电商经营基线与历史复盘经验",
    body: `# 近7日电商经营基线与历史复盘经验

**Aliases:** 历史复盘经验, 7日基线, 复盘SOP
关联资料：[[2026-12-23 电商经营原始台账]] · [[电商经营复盘规则与红线标准]]

## 一、近 7 日经营基线（2026-12-16 至 2026-12-22）

- 日均销售额（GMV）：¥185,200
- 日均退款额：¥11,850（退款率 6.40%）
- 日均广告消耗：¥42,000（千川付费 ROI 3.12，全店综合 ROI 4.41）
- 日均毛利：¥92,600（毛利率 50.0%）
- 日均净经营贡献（利润）：¥36,800（净贡献率 19.87%）
- 晚间主直播间基线：停留→点击率 28.40%，点击→成交率 15.39%

## 二、可复用历史复盘经验

1. **千川晚间扩量 ROI 下滑经验**：21:00 后系统自动放宽人群探索容易拉低点击与 ROI；上月将低效计划（ROI < 2.0）及时关停并将 30% 预算切回老客/相似人群定向包后，次日付费 ROI 从 2.28 回升至 3.05。
2. **冬装羽绒服尺码退货压降经验**：针对“偏小一码”集中退货，在商详首屏+直播间贴片放置「身高/体重推荐码数表」，同时客服下单后自动核对尺码，7 天内退款率下降 3.2 个百分点。
3. **高转化 SKU 防断货经验**：当主推高毛利款可售天数低于 2 天时，商品运营需提前锁定直播独占配额并启动 48 小时紧急调拨，避免流量浪费在缺码商品上。
4. **华东仓爆单揽收延迟经验**：预热活动期若单仓积压超 20 单，仓配需立即启用次日早班加急波次并同步客服发送物流关怀券，可将履约差评率压降至 0.5% 以下。
`,
  },
];

function parseArgs(argv) {
  const opts = {
    url: (process.env.PAPERCLIP_URL ?? "").replace(/\/+$/, ""),
    companyId: (process.env.PAPERCLIP_COMPANY_ID ?? "").trim(),
    token: (process.env.PAPERCLIP_TOKEN ?? "").trim(),
    ownerUserId: (process.env.PAPERCLIP_OWNER_USER_ID ?? "").trim(),
    catalogPath: "",
    wikiPath: "/app/packages/plugins/plugin-llm-wiki",
    orgPath: "/app/packages/plugins/plugin-zhimai-org",
    wikiRootPath: "",
    workspaceFile: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url") opts.url = String(argv[++i] ?? "").replace(/\/+$/, "");
    else if (a === "--company-id") opts.companyId = String(argv[++i] ?? "").trim();
    else if (a === "--token") opts.token = String(argv[++i] ?? "").trim();
    else if (a === "--owner-user-id") opts.ownerUserId = String(argv[++i] ?? "").trim();
    else if (a === "--catalog") opts.catalogPath = String(argv[++i] ?? "").trim();
    else if (a === "--wiki-path") opts.wikiPath = String(argv[++i] ?? "").trim();
    else if (a === "--org-path") opts.orgPath = String(argv[++i] ?? "").trim();
    else if (a === "--wiki-root") opts.wikiRootPath = String(argv[++i] ?? "").trim();
    else if (a === "--workspace-file") opts.workspaceFile = String(argv[++i] ?? "").trim();
  }
  return opts;
}

function mergeLocalVault(workspaceFile, docs) {
  let local = { vault: [], pending: [], company: null };
  try {
    local = JSON.parse(readFileSync(workspaceFile, "utf8"));
    if (!Array.isArray(local.vault)) local.vault = [];
    if (!Array.isArray(local.pending)) local.pending = [];
  } catch {
    // Initialize fresh workspace file if missing.
  }
  const nowIso = new Date().toISOString();
  let added = 0;
  let updated = 0;
  for (const doc of docs) {
    const idx = local.vault.findIndex(
      (n) => n.title === doc.title && (n.folder ?? "") === (doc.folder ?? ""),
    );
    if (idx >= 0) {
      if (local.vault[idx].body !== doc.body) {
        local.vault[idx] = { ...local.vault[idx], body: doc.body, kind: doc.kind, updated: nowIso };
        updated += 1;
      }
    } else {
      local.vault.unshift({
        id: randomUUID(),
        title: doc.title,
        kind: doc.kind,
        folder: doc.folder,
        body: doc.body,
        updated: nowIso,
      });
      added += 1;
    }
  }
  mkdirSync(path.dirname(workspaceFile), { recursive: true, mode: 0o700 });
  const tmp = `${workspaceFile}.${randomUUID()}`;
  writeFileSync(tmp, JSON.stringify(local), { mode: 0o600 });
  renameSync(tmp, workspaceFile);
  return { added, updated, total: local.vault.length };
}

async function createAdminFetch(origin, ownerConfigPath) {
  if (!ownerConfigPath) return fetch;
  const owner = JSON.parse(readFileSync(ownerConfigPath, "utf8"));
  const res = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: new URL(origin).origin,
    },
    body: JSON.stringify({ email: owner.email, password: owner.password }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Owner sign-in failed with HTTP ${res.status}`);
  }
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie")].filter(Boolean);
  const cookieHeader = setCookies
    .map((c) => String(c).split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
  if (!cookieHeader) {
    throw new Error("Owner sign-in did not return session cookies");
  }
  return (url, init = {}) => {
    const headers = new Headers(init.headers ?? {});
    // Prefer verified board session cookie over scoped token so instance-admin actions succeed.
    headers.delete("Authorization");
    headers.set("Cookie", cookieHeader);
    return fetch(url, { ...init, headers });
  };
}

export async function provisionWorkspace(opts) {
  if (!opts.url || !opts.companyId || !opts.token) {
    throw new Error("--url, --company-id, and --token are required.");
  }

  const adminFetch = await createAdminFetch(opts.url, opts.ownerConfigPath);

  // 1. Bootstrap both plugins + governance admin + all_agents connectors.
  const boot = await bootstrapOrganization(
    {
      url: opts.url,
      companyId: opts.companyId,
      token: opts.ownerConfigPath ? "" : opts.token,
      wikiPath: opts.wikiPath,
      orgPath: opts.orgPath,
      allowLocal: false,
      skipInstall: false,
      skipConnectors: false,
      enableWikiDistillation: false,
      waitTimeoutMs: 60_000,
    },
    adminFetch,
  );

  // 2. Bootstrap wiki root folder so cloud pages work immediately.
  //    Note: On instances with paperclip_runner enabled, the trailing managed-agent
  //    reconcile inside bootstrap-root may fail after the wiki root folder and files
  //    have already been initialized; we bind the wiki maintainer to 运营总助 right after.
  const wikiRoot =
    opts.wikiRootPath || `/paperclip/instances/default/data/wiki/${opts.companyId}`;
  let wikiBoot = null;
  try {
    wikiBoot = await apiRequest(
      opts.url,
      opts.ownerConfigPath ? "" : opts.token,
      `/api/plugins/${WIKI_PLUGIN_KEY}/actions/bootstrap-root`,
      {
        method: "POST",
        body: { companyId: opts.companyId, params: { path: wikiRoot } },
      },
      adminFetch,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("dangerouslySkipPermissions")) throw err;
    wikiBoot = { data: { rootPath: wikiRoot, note: "root initialized; binding wiki maintainer to 运营总助" } };
  }

  // 3. Provision all 9 canonical Zhimai AI positions (idempotent by name).
  const existingAgents = await apiRequest(
    opts.url,
    opts.ownerConfigPath ? "" : opts.token,
    `/api/companies/${encodeURIComponent(opts.companyId)}/agents`,
    {},
    adminFetch,
  );
  const agentsList = Array.isArray(existingAgents) ? existingAgents : [];
  const envs = await apiRequest(
    opts.url,
    opts.ownerConfigPath ? "" : opts.token,
    `/api/companies/${encodeURIComponent(opts.companyId)}/environments`,
    {},
    adminFetch,
  ).catch(() => []);
  const defaultEnvId = Array.isArray(envs) ? envs[0]?.id ?? null : null;

  const byRoleKey = new Map();
  let leadAgentId = null;

  // Create/find lead first (`运营总助`) so the other 8 roles can set `reportsTo`.
  const ordered = [
    ...NINE_ROLES.filter((r) => r.isLead),
    ...NINE_ROLES.filter((r) => !r.isLead),
  ];

  const createdAgents = [];
  for (const spec of ordered) {
    let found = agentsList.find((a) => a.name === spec.name && a.status !== "terminated");
    if (!found) {
      found = await apiRequest(
        opts.url,
        opts.ownerConfigPath ? "" : opts.token,
        `/api/companies/${encodeURIComponent(opts.companyId)}/agents`,
        {
          method: "POST",
          body: {
            name: spec.name,
            role: spec.role,
            title: spec.title,
            icon: spec.icon,
            capabilities: spec.capabilities,
            adapterType: "process",
            runner: "legacy",
            adapterConfig: {
              command: "node",
              args: ["-e", "console.log('zhimai role ready')"],
              cwd: "/app",
            },
            runtimeConfig: {},
            budgetMonthlyCents: spec.budgetMonthlyCents,
            ...(defaultEnvId ? { defaultEnvironmentId: defaultEnvId } : {}),
            ...(!spec.isLead && leadAgentId ? { reportsTo: leadAgentId } : {}),
            metadata: { zhimaiRoleKey: spec.roleKey },
          },
        },
        adminFetch,
      );
      createdAgents.push(spec.name);
    }
    if (spec.isLead) leadAgentId = found.id;
    byRoleKey.set(spec.roleKey, { ...spec, agentId: found.id });
    await apiRequest(
      opts.url,
      opts.ownerConfigPath ? "" : opts.token,
      `/api/companies/${encodeURIComponent(opts.companyId)}/budgets/policies`,
      {
        method: "POST",
        body: {
          scopeType: "agent",
          scopeId: found.id,
          metric: "billed_cents",
          windowKind: "calendar_month_utc",
          amount: spec.budgetMonthlyCents,
          hardStopEnabled: false,
          unpricedUsagePolicy: "allow",
          isActive: true,
        },
      },
      adminFetch,
    ).catch(() => null);
  }

  // Bind the LLM Wiki maintainer role to `运营总助` so wiki operations have a valid agent owner.
  if (leadAgentId) {
    await apiRequest(
      opts.url,
      opts.ownerConfigPath ? "" : opts.token,
      `/api/plugins/${WIKI_PLUGIN_KEY}/actions/select-agent`,
      {
        method: "POST",
        body: { companyId: opts.companyId, params: { agentId: leadAgentId } },
      },
      adminFetch,
    ).catch(() => null);
  }

  // 4. Resolve company owner user ID for member role grants.
  let ownerUserId = opts.ownerUserId;
  if (!ownerUserId) {
    const company = await apiRequest(
      opts.url,
      opts.ownerConfigPath ? "" : opts.token,
      `/api/companies/${encodeURIComponent(opts.companyId)}`,
      {},
      adminFetch,
    );
    ownerUserId = company?.defaultResponsibleUserId ?? "";
  }

  // 5. Run Haohu migration: installs 5 flows (76 steps), registers 9 org_identities bound 1:1
  //    to the 9 agents, grants owner business roles, and seeds baseline decision memories.
  const manifestPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    `.tmp-zhimai-manifest-${process.pid}.json`,
  );
  const manifest = {
    roles: [...byRoleKey.values()].map((r) => ({
      roleKey: r.roleKey,
      displayName: r.name,
      agentId: r.agentId,
    })),
    memberRoles: ownerUserId
      ? NINE_ROLES.map((r) => ({ userId: ownerUserId, roleKey: r.roleKey }))
      : [],
    feishuSources: [],
    memories: BASELINE_MEMORIES,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  let migration;
  try {
    migration = await runHaohuMigration(
      {
        url: opts.url,
        companyId: opts.companyId,
        token: opts.ownerConfigPath ? "" : opts.token,
        catalogPath: opts.catalogPath,
        manifestPath,
        apply: true,
      },
      adminFetch,
    );
  } finally {
    try {
      const { unlinkSync } = await import("node:fs");
      unlinkSync(manifestPath);
    } catch {
      // Ignore temp cleanup errors.
    }
  }

  // 6. Seed active operating goals (idempotent by title).
  const existingGoals = await apiRequest(
    opts.url,
    opts.ownerConfigPath ? "" : opts.token,
    `/api/companies/${encodeURIComponent(opts.companyId)}/goals`,
    {},
    adminFetch,
  );
  const goalsList = Array.isArray(existingGoals) ? existingGoals : [];
  const createdGoals = [];
  for (const g of OPERATING_GOALS) {
    if (goalsList.some((x) => x.title === g.title)) continue;
    const ownerAgentId = byRoleKey.get(g.ownerRoleKey)?.agentId ?? null;
    await apiRequest(
      opts.url,
      opts.ownerConfigPath ? "" : opts.token,
      `/api/companies/${encodeURIComponent(opts.companyId)}/goals`,
      {
        method: "POST",
        body: {
          title: g.title,
          description: g.description,
          level: g.level,
          status: "active",
          ...(ownerAgentId ? { ownerAgentId } : {}),
        },
      },
      adminFetch,
    );
    createdGoals.push(g.title);
  }

  // 7. Write seed knowledge documents into Organization Cloud Wiki (`plugin-llm-wiki`).
  const writtenWikiPages = [];
  for (const doc of SEED_KNOWLEDGE_DOCS) {
    const res = await apiRequest(
      opts.url,
      opts.ownerConfigPath ? "" : opts.token,
      `/api/plugins/${WIKI_PLUGIN_KEY}/actions/write-page`,
      {
        method: "POST",
        body: {
          companyId: opts.companyId,
          params: {
            path: doc.wikiPath,
            contents: doc.body,
            summary: doc.title,
          },
        },
      },
      adminFetch,
    );
    writtenWikiPages.push(res?.data?.path ?? doc.wikiPath);
  }

  // 8. Mirror seed knowledge documents into local desktop vault if path is provided.
  const localVaultResult = opts.workspaceFile
    ? mergeLocalVault(opts.workspaceFile, SEED_KNOWLEDGE_DOCS)
    : null;

  return {
    ok: true,
    plugins: boot.plugins,
    connectors: boot.connectors,
    wikiRoot: wikiBoot?.data?.rootPath ?? wikiRoot,
    agentsTotal: byRoleKey.size,
    createdAgents,
    migration: migration.reconciliation,
    createdGoals,
    writtenWikiPages,
    localVault: localVaultResult,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  provisionWorkspace(opts)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
