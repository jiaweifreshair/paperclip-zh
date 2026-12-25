# 企业智能组织 · 最小改动部署与原生 MCP 贯通指南

## 架构职责（零魔改双成熟产品）

1. **Paperclip-zh（企业智能组织唯一主脑 · PostgreSQL）**
   - 原生核心承载：公司与成员鉴权（`authenticated`）、岗位与预算（`agents`）、业务案例与交接（`cases` / `case-handoffs`）、审批流（`approvals`）、企业共享技能（`company-skills`）、文档与全文检索（`documents`）、以及原生 OAuth 2.1 Streamable HTTP **`/mcp/paperclip`**。
   - 官方插件 `@paperclipai/plugin-llm-wiki`：提供 `Wiki Maintainer` 托管 Agent 与 `paperclip-distill` 自动蒸馏，让组织知识在业务运转中持续自进化。
   - 独立插件 `@zhimai/plugin-org`（[plugin-zhimai-org](../packages/plugins/plugin-zhimai-org)）：在独立 PG 命名空间 `plugin_zhimai_org_52870edbee` 中承载多租户可升级流程引擎（`v1 → v2`、结构化材料/计算账本、CAS-first 与原子幂等、严格 LLM 脱敏边界）与企业级原生 HTTPS 飞书治理同步器（`instanceConfigSchema` + `ctx.secrets` 按公司隔离、429/瞬断宽限期、变更保授权 + 哈希确认、403/404 撤权即刻清空 4 维实体表）。
   - 通用桥接 [plugin-tools.ts](../server/src/services/public-mcp/plugin-tools.ts)：自动将已启用插件（`plugin-llm-wiki` + `@zhimai/plugin-org`）的工具按 OAuth `companyId`、成员角色（阻断降级 `viewer` 写越权）与三级 Scope（`read` / `write` / `configure`）暴露到原生 `/mcp/paperclip`。
2. **Nuphos（档位 A 薄壳共生：原生桌面端 + 弱化原生服务端）**
   - 保持上游原生洁净（历史自研重后端代码完整归档至 `nuphos` 的 `backup/legacy-zhimai-org` 分支）。
   - 不再承载企业组织数据库、不内嵌 Paperclip Web 侧栏；通过 Nuphos 原生 `team_mcp_servers` 直连 Paperclip `/mcp/paperclip`（OAuth 2.1）及可选官方飞书 MCP（`@larksuiteoapi/lark-mcp`），将 Nuphos 本机多模型与本地执行能力与企业共享组织能力无缝结合。
3. **飞书双轨分工（不重复造轮子 + 不违背企业治理底线）**
   - **交互轨道（官方 `@larksuiteoapi/lark-mcp` + 本机 `lark-cli`）**：日历、消息、审批查阅、临时搜云盘/文档等对话交互，直接挂入官方 `@larksuiteoapi/lark-mcp`（Streamable HTTP `/mcp`）。
   - **治理与结构化轨道（`@zhimai/plugin-org` 服务端原生 HTTPS 同步）**：进入正式业务流程的核心台账、客户/订单/商品/场次 4 维实体自动取数、租约宽限期、撤权清库与原始金额/账号脱敏隔离，统一走 `@zhimai/plugin-org` 后台同步。

---

## 1. Linux / Docker 启动 Paperclip-zh 私有云（含可选官方飞书 MCP）

```bash
cd deploy
cp .env.example .env  # 配置 POSTGRES_PASSWORD, PAPERCLIP_PUBLIC_URL, BETTER_AUTH_SECRET

# 仅启动 Paperclip-zh + PostgreSQL 18 主脑
docker compose up -d

# 如需同时启动官方飞书交互式 MCP（@larksuiteoapi/lark-mcp，需在 .env 配置 FEISHU_APP_ID / FEISHU_APP_SECRET）
docker compose --profile feishu-mcp up -d
```

> **安全提醒**：`feishu-mcp` 默认仅绑定 `127.0.0.1:3101` 并使用 `FEISHU_MCP_TOOLS=preset.light` 与环境变量传参（不进入进程 `argv`）。若需跨机访问，必须置于带鉴权（如 Bearer Token / OAuth 网关）的 HTTPS 反向代理之后，切勿裸露公网端口。

启动后在 Paperclip Web（`${PAPERCLIP_PUBLIC_URL}`）完成管理员注册与组织创建，并运行一键初始化脚本（自动安装/启用 `plugin-llm-wiki` 与 `zhimai.plugin-org`、初始化公司治理管理员，并为公司全部 Agent 授予这两个插件的隐式连接器工具权限）：

```bash
PAPERCLIP_URL=https://org.example.com \
PAPERCLIP_COMPANY_ID=<company-uuid> \
PAPERCLIP_TOKEN=<pcp_board_...> \
node deploy/bootstrap-org.mjs \
  --wiki-path /app/packages/plugins/plugin-llm-wiki \
  --org-path /app/packages/plugins/plugin-zhimai-org \
  --enable-wiki-distillation
```

### 从独立目录导入组织流程

业务配置可放在私有部署目录。目录中 `pack.json` 包含 `version` 和 `plans` 数组，`roles.json` 将岗位标识映射为显示名称。流程由目标公司的 `zhimai.plugin-org` 执行。请先启用所需的核算包，例如预存授权、锁定和利润试算使用的 `qianchuan-v1`，该包仅在步骤显式指定时启用，不发起交易。

```sh
node deploy/install-org-flows.mjs "$PACK_DIR" --check
# 通过环境提供 PAPERCLIP_URL、PAPERCLIP_COMPANY_ID、PAPERCLIP_TOKEN
node deploy/install-org-flows.mjs "$PACK_DIR" --apply
node deploy/install-org-flows.mjs "$PACK_DIR" --verify
```

默认的 `--check` 在本地检查基本结构和岗位引用。`--apply` 使用组织管理员凭据，仅补齐缺少的岗位，每批导入最多 16 个定义。发生冲突时会停止，已完成的批次保留。相同版本和内容可重试，修改定义需要新版本。`--verify` 只读核对岗位、版本、名称、说明、启用状态和步骤数。导入不会变更成员权限、绑定代理或启动工单。

### 迁移存量资产

如需迁移「三尾鱼/皓湖」存量资产（5 条标准流程 / 76 个步骤、9 个岗位身份、人类成员角色授权、飞书源 ACL 与脱敏基线记忆），先 `--dry-run` 预演核对，再 `--apply` 幂等迁移并对账：

```bash
# 预演与校验（不写入）
node deploy/migrate-legacy-haohu.mjs --catalog ../皓湖电商运营/catalog.json --dry-run

# 执行迁移并输出对账回执
PAPERCLIP_URL=https://org.example.com \
PAPERCLIP_COMPANY_ID=<company-uuid> \
PAPERCLIP_TOKEN=<pcp_board_...> \
node deploy/migrate-legacy-haohu.mjs \
  --catalog ../皓湖电商运营/catalog.json \
  --manifest ./haohu-org-manifest.json \
  --apply
```

## 1.5 智脉桌面端自托管打包与更新隔离

在 `nuphos/apps/desktop` 中使用独立配置 `electron-builder.zhimai.json5` 构建智脉品牌安装包（默认禁止从上游 `nuphos.ai` 拉取覆盖包；签名证书与私服更新源均通过环境变量注入，严禁写入仓库）：

```bash
cd nuphos/apps/desktop
npm run electron:build:zhimai
# 生产运行时配置私有 HTTPS 更新源（未配置时自动禁用上游更新）：
# ZHIMAI_UPDATE_FEED_URL=https://releases.example.com/desktop
# ZHIMAI_DOWNLOAD_URL=https://releases.example.com/download
```

---

## 2. 将 Nuphos 原生接入 Paperclip `/mcp/paperclip` 与官方飞书 MCP

```bash
NUPHOS_API_URL=https://nuphos.example.com \
NUPHOS_TOKEN=<nuphos-admin-token> \
NUPHOS_TEAM_ID=<nuphos-team-id> \
PAPERCLIP_MCP_URL=https://org.example.com/mcp/paperclip \
FEISHU_MCP_URL=https://feishu-mcp.example.com/mcp \
FEISHU_MCP_BEARER_TOKEN=<reverse-proxy-bearer-token> \
node deploy/connect-nuphos-mcp.mjs
```

> - 仅接 Paperclip 时省略 `FEISHU_MCP_URL` 即可；脚本支持幂等重跑与大小写不敏感查重，若已有同名配置但 URL/鉴权方式冲突会显式报错退出。
> - 本地开发连 `http://127.0.0.1:3100/mcp/paperclip` 或 `http://127.0.0.1:3101/mcp` 时，在 Nuphos 后端设置 `OUTBOUND_ALLOW_PRIVATE_HOSTS=true`（Nuphos 原生支持）。

每位成员在 Nuphos 桌面端完成一次 Paperclip OAuth 2.1 浏览器登录后，即可在任意多模型对话中按权限调用：
- **Paperclip 原生工具**：`paperclip_list_agents`、`paperclip_list_skills`、`paperclip_read_skill_file`、`paperclip_write_skill_file`、`paperclip_create_task`、`paperclip_read_document`、`paperclip_write_document`、`paperclip_pending_approvals`
- **自进化 Wiki 工具**：`plugin_paperclipai_plugin-llm-wiki__wiki_search`、`wiki_read_page`、`wiki_write_page`
- **智脉治理与流程工具**：`plugin_zhimai_plugin-org__zhimai_flow_*`、`zhimai_feishu_*`、`zhimai_entity_lookup`、`zhimai_memory_recall`、`zhimai_events_poll`（管理员额外拥有 `zhimai_admin_bootstrap` / `zhimai_admin_handover` / `zhimai_org_identity_register`）
- **飞书官方交互工具**（可选启用 `feishu-official`）：日程、消息、临时文档/多维表格检索与操作

---

## 3. 异地加密备份与空白机器恢复（Stage 1）

> **关键运维提示**：空白机器完整恢复除了 PostgreSQL 数据库外，还必须同时包含 **`/paperclip` 数据卷**（内含 Paperclip 密钥主钥匙 `secrets/master.key`、`plugin-llm-wiki` 的本地 Markdown 知识库目录以及附件）与 Nuphos MongoDB（如部署了自托管 Nuphos 后端）。建议将 `/paperclip` 目录与公司业务资产目录一并打包或分别通过 `--assets` 备份。

```bash
# 一键全量加密备份（PG + 可选 Mongo + `/paperclip` 含 master.key/LLM Wiki + 业务 Skills/Catalog）
ZHIMAI_BACKUP_KEY=<64位十六进制主密钥> \
DATABASE_URL=postgresql://paperclip:<password>@127.0.0.1:5432/paperclip \
MONGODB_URI=mongodb://127.0.0.1:27017/nuphos \
node deploy/backup-restore.mjs backup \
  --out ./backups \
  --offsite /mnt/offsite-vault \
  --paperclip-dir /paperclip \
  --assets ./packages/plugins/plugin-zhimai-org

# 空白机器一键恢复并自动 pg_restore 回灌（仅需异地 .manifest.json + .enc + 主密钥）
ZHIMAI_BACKUP_KEY=<64位十六进制主密钥> \
DATABASE_URL=postgresql://paperclip:<password>@127.0.0.1:5432/paperclip \
node deploy/backup-restore.mjs restore \
  --manifest /mnt/offsite-vault/<snapshotId>.manifest.json \
  --target ./restored \
  --paperclip-target /paperclip \
  --apply-pg
```
