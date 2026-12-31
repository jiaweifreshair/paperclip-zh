# 本地 MCP 连接

使用 Node.js 24，以下命令在技能目录运行。脚本自动定位项目工作树或独立包内的模块。运行前保留 scripts、references 和 assets 的目录关系。不要只复制 SKILL.md。

## 直接调用

```sh
node scripts/configure.mjs skills
node scripts/configure.mjs plan references/example.json new-project-preview
```

plan 调用 MCP 后创建全新的输出目录。plan.json 用于人工复核，source.json 为原生导入源，import.zip 为可上传的组织包。不要把整个配置技能 ZIP 当作组织导入包。

## 常驻连接

在允许的 MCP 宿主注册 stdio 服务。下面的路径占位符替换为实际绝对路径，宿主只需传入本次任务所需的变量。未注册时可继续使用直接调用方式。

```json
{
  "mcpServers": {
    "paperclip-zh-configure": {
      "command": "node",
      "args": ["/absolute/path/paperclip-zh-configure/scripts/mcp.mjs"]
    }
  }
}
```

离线计划不需要任何凭据。在线预览要求宿主通过环境提供 PAPERCLIP_URL、PAPERCLIP_COMPANY_ID 和 PAPERCLIP_TOKEN，目标为已授权的原生管理入口，使用 HTTPS。不要从网页取会话，不要将凭据写进需求、命令行、配置文件或聊天。组织网关未开放导入接口时停止。写入还要求管理员在受控进程环境中启用 PAPERCLIP_ENABLE_WRITES=1，并由宿主对创建和分配操作取得用户确认。

## 分步操作

```sh
node scripts/configure.mjs preview request.json
node scripts/configure.mjs create request.json <已核对的摘要>
node scripts/configure.mjs assign-preview bindings.json
node scripts/configure.mjs assign bindings.json <已核对的摘要>
node scripts/configure.mjs flow request.json ids.json new-flow-output
```

尖括号表示占位符，替换时一并去掉。常驻服务仅保留最近一次预览，15 分钟内可用一次。直接调用方式每次启动新进程，执行前重新预览并比对之前核准的摘要。配置变化需要重新确认。创建后核对读回编号，分配后核对新增项和旧版本锁定。避免同时编辑同一岗位。存在未核实写入时按组织的实际状态处理。

bindings.json 是数组，每项含 agentId 及 skills 字符串数组。ids.json 包含 projectId、workspaceId 和 agents 对象，agents 为 rd_pm、rd_biz、rd_dev、rd_qa、rd_ops 分别映射到真实的岗位 UUID。工作区和身份先由目标组织核实。flow 只生成文件，不调用插件动作。

## 运行研发任务

独立包可先运行 `node scripts/configure.mjs self-test`。使用现有项目时另配项目编号与受信工作树，按 [研发操作说明](development.md) 查询进度。组织配置与研发任务各保留一份最近预览，两个摘要不能互换。
