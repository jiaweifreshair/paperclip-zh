# 多组织生产部署与双轨飞书运维手册（Multi-Org Production Runbook）

本手册面向将 **Paperclip-zh（PostgreSQL 18 主脑 + `@zhimai/plugin-org` + `@paperclipai/plugin-llm-wiki`）** 与 **Nuphos（薄壳桌面端）** 投入多公司独立运行的生产运维团队。

---

## 1. 启动生产容器栈（Paperclip-zh + PostgreSQL 18）

```bash
cd paperclip-zh/deploy
cp .env.example .env
# 编辑 .env：填写强随机 POSTGRES_PASSWORD、BETTER_AUTH_SECRET（>=32字节）、PAPERCLIP_PUBLIC_URL、PAPERCLIP_DATA_DIR
mkdir -p ./data/paperclip && chmod 700 ./data/paperclip
chmod 600 .env

# 启动 Paperclip 主脑（target: production 精简镜像）+ PostgreSQL 18
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3100/api/health
```

**升级时请一起更新 Paperclip 服务、插件 SDK 和智脉插件。** 插件写入流程时使用宿主的 `db.executeAtomic`。旧宿主不支持此方法，禁止只替换插件。数据目录、备份和密钥应放在构建上下文之外。内置忽略规则覆盖默认的 `deploy/data`、`deploy/.env` 和 `deploy/backups`，自定义路径需另行核对。

服务健康检查要求返回 `status=ok` 且 `deploymentMode=authenticated`。按 [README](README.md) 安装或更新插件，并核对智脉的 `issue.interactions.read`、`issue.interactions.respond` 和数据库写权限。用授权账号读取目标组织流程列表并验证一次待审批回执，再切换日常流量。

流程进度、步骤回执、验收记忆与请求结果在同一个数据库事务内提交。原生审批卡属于宿主，可能先于流程完成更新。若出现这种中断，核对卡片结论，使用同一请求键、版本及原决定重试。流程会复用匹配的回执并拒绝相反决定。升级前已有的矛盾记录或缺失回执需单独核对，升级不会改写历史。

> 安全基线：`docker-compose.yml` 默认将 Paperclip（`3100`）与 PostgreSQL（`5432`）均严格绑定在 `127.0.0.1`。公网/内网接入请前置 TLS 反向代理（Nginx/Caddy/Tailscale），并将 `.env` 中的 `PAPERCLIP_PUBLIC_URL` 设为 `https://org.example.com`、`PAPERCLIP_DEPLOYMENT_EXPOSURE=public`。

---

## 2. 两家公司独立运行与租户隔离初始化（Stage 2 + Stage 6）

在 Paperclip 控制台创建 Company A（如 `皓湖电商`）与 Company B（如 `星云科技`）后，各自使用对应公司的 OAuth 2.1（含 `paperclip:read paperclip:write paperclip:configure offline_access`）执行初始化：

1. **一键初始化插件、管理员与 Agent 工具授权**（每家公司独立）：
   - 运行 `node ./bootstrap-org.mjs --url https://org.example.com --company-id <company-uuid> --token <pcp_board_...> --wiki-path /app/packages/plugins/plugin-llm-wiki --org-path /app/packages/plugins/plugin-zhimai-org --enable-wiki-distillation`，自动完成插件启用、首位治理管理员初始化（`admin-bootstrap`），并将 `zhimai.plugin-org` 与 `paperclipai.plugin-llm-wiki` 的隐式连接器授权给 `all_agents`（解决新装插件默认无 Agent 工具权限的问题）。
   - 如迁移存量「三尾鱼/皓湖」9 岗位与 5 流程/76 步骤，先运行 `node ./migrate-legacy-haohu.mjs --catalog ../../皓湖电商运营/catalog.json --dry-run` 预演，再用 `--apply` 幂等迁移并对账。
   - `zhimai_org_identity_register`：绑定公司级 AI 岗位（`roleKey` → 公司内 `public.agents.id`），岗位归属公司，不绑定员工个人账号。
   - `zhimai_admin_handover`：管理员离职交接时，由现任管理员发起原子交接，停用原管理员后组织 AI 岗位与在途流程不受任何影响。
2. **飞书双轨接入**：
   - **治理轨道（强安全 / 自动实体索引 / Wiki 同步）**：在 Paperclip 插件公司配置中绑定各公司独立的 `feishu.appId` / `feishu.appSecret` SecretRef，通过 `zhimai_feishu_connect` 接入。公开知识源（`grants: []`）可开启 `syncToWiki: true` 自动写入 Paperclip 文档供 `plugin-llm-wiki` 蒸馏；受限文档（`grants.length > 0`）严禁开启 `syncToWiki`。
   - **交互轨道（官方 `@larksuiteoapi/lark-mcp`）**：在 `.env` 中锁定明确的 `FEISHU_MCP_VERSION`（禁止 `latest`），且多公司场景**禁止**两家公司共用同一个 `tenant_access_token` sidecar！请为每家公司启动独立端口的 `feishu-mcp` 实例并前置鉴权 HTTPS 反向代理（或改用个人 OAuth `user_access_token` 模式），再通过 [connect-nuphos-mcp.mjs](./connect-nuphos-mcp.mjs) 分别注册到对应 Nuphos 团队的 `team_mcp_servers`：
     ```bash
     # Company A 团队挂载 Paperclip + 专属飞书官方 MCP（带反向代理 Bearer 鉴权）
     NUPHOS_API_URL=https://nuphos.example.com \
     NUPHOS_TEAM_ID=<team-a-id> \
     NUPHOS_TOKEN=<team-a-admin-token> \
     PAPERCLIP_MCP_URL=https://org.example.com/mcp/paperclip \
     FEISHU_MCP_URL=https://feishu-mcp-company-a.internal/mcp \
     FEISHU_MCP_BEARER_TOKEN=<company-a-feishu-proxy-bearer-token> \
     node ./connect-nuphos-mcp.mjs
     ```
     > 如使用个人 OAuth 模式，将 `FEISHU_MCP_BEARER_TOKEN` 替换为 `FEISHU_MCP_AUTH_TYPE=oauth`。
3. **验证跨公司零越权**：
   - Company B 成员调用 `zhimai_flow_list`、`zhimai_memory_recall`、`zhimai_events_poll` 或试图伪造 `companyId: <companyA>` 时，服务端 OAuth 强制覆写为自身租户，返回 0 条 Company A 数据。
   - AI Agent 即使伪造 `__mcpCallerIsAdmin: true` 或自报 `roleKey`，会被 `plugin-tool-registry.ts` 与 `worker.ts` 强制剥离并仅按 `org_identities` 服务端映射鉴权。

---

## 3. Nuphos 桌面端实时推送与工作台绑定

Nuphos 桌面端支持两种严格鉴权的组织绑定方式（均保持薄壳，零后端改造）：

- **方式 A（推荐，团队级环境变量 + 白名单发现）**：
  ```bash
  export NUPHOS_ORG_COMPANY_ID="<company-uuid>"
  export NUPHOS_ORG_TOKEN="<paperclip-board-api-key>"     # pcp_board_...
  export NUPHOS_ORG_TEAM_ID="<nuphos-team-id>"            # 必填：防止跨团队串号
  export NUPHOS_ORG_USER_ID="<nuphos-user-id>"            # 必填：防止跨账号串号
  # 二选一：直接锁定源，或允许在指定白名单内从团队已注册的 /mcp/paperclip 自动发现
  export NUPHOS_ORG_PAPERCLIP_ORIGIN="https://org.example.com"
  # export NUPHOS_ORG_ALLOWED_ORIGINS="https://org.example.com"
  ```
- **方式 B（传统文件绑定）**：设置 `NUPHOS_ORG_BINDINGS=/path/to/bindings.json`（必须为非软链普通文件，权限 `0600`；未命中时严格返回未绑定，绝不穿透至环境变量）。

绑定生效后，`useOrganization` 在工作台就绪（`connection === 'ready'`）时自动通过 Electron 主进程 `live-hub.ts`（结合 `onPageGone` 防止重载/崩溃泄漏）复用单条公司级 WebSocket（`wss://.../api/companies/:companyId/events/ws`，通过 Undici 发送 `Authorization: Bearer <pcp_board_...>` 请求头），在流程启动、AI 唤醒、核验卡片创建、交付完成时 **~250ms 内触发前端即时刷新**。

---

## 4. 定时异地加密备份与空白主机恢复演练（Stage 1）

1. **每日自动备份**：配置 `/etc/zhimai/backup.env`（非软链、权限 `0600`）与 `/etc/zhimai/backup.key`（非软链、权限 `0600`），并挂载 [backup-cron-example.sh](./backup-cron-example.sh)：
   ```bash
   openssl rand -hex 32 > /etc/zhimai/backup.key && chmod 600 /etc/zhimai/backup.key
   ```
   每次快照同时加密打包 PostgreSQL `pg_dump -Fc`、`PAPERCLIP_DATA_DIR`（含 `secrets/master.key` 与 `plugin-llm-wiki` 目录）以及公司 Skills/Catalog；严格校验 JSON 回执、`hasSecretsMasterKey: true` 及双端非空文件后才执行过期清理。
2. **空白主机一键恢复演练（严格顺序）**：
   ```bash
   cd paperclip-zh/deploy
   # Step 1: 先仅拉起空白 PostgreSQL 18 并等待 healthy（不要先启动 paperclip！）
   docker compose up -d postgres
   until docker compose exec -T postgres pg_isready -U "${POSTGRES_USER:-paperclip}" -d "${POSTGRES_DB:-paperclip}"; do sleep 2; done

   # Step 2: 从异地密文库一键恢复 PG18（--single-transaction）与 PAPERCLIP_DATA_DIR（含 secrets/master.key + wiki）
   DATABASE_URL="postgresql://${POSTGRES_USER:-paperclip}:${POSTGRES_PASSWORD}@127.0.0.1:${POSTGRES_PORT:-5432}/${POSTGRES_DB:-paperclip}" \
   node ./backup-restore.mjs restore \
     --manifest /mnt/offsite-vault/zhimai/<snapshotId>.manifest.json \
     --target /tmp/zhimai-restore \
     --paperclip-target "${PAPERCLIP_DATA_DIR:-./data/paperclip}" \
     --key-file /etc/zhimai/backup.key \
     --apply-pg

   # Step 3: 启动 paperclip（挂载已恢复的 PAPERCLIP_DATA_DIR 与 PG18）并验收健康状态
   docker compose up -d paperclip
   curl -fsS http://127.0.0.1:3100/api/health
   ```
   验收确认公司 AI 身份、在途流程、决策记忆、飞书密钥解密与 LLM Wiki 页面全部完整在线。
