# 三个工程岗位使用同一套 Codex

适用于同一人负责的开发、测试和运维预检。智脉协同保留工单、人工审批与验收。执行机通过本地 MCP 按需运行 Codex CLI，一次只处理一个岗位的请求。它不会常驻轮询，不会自动改代码、提交、部署或转接 97API。

## 接入前确认

- 操作者与执行机都应在 [OpenAI 支持范围](https://help.openai.com/en/articles/7947663) 内，组织允许向 OpenAI 发送该文件和需求。使用本人独占的受信机器和账号，不把个人登录分发给团队。不要从另一台电脑复制凭据。
- 使用 Node.js 24 和支持本包参数的 Codex CLI。如无登录，由本人在执行机通过官方登录完成 [ChatGPT 授权](https://developers.openai.com/codex/auth/)。不传 API key。宿主应隔离其他模型配置和第三方工具服务。
- 先在工作区核对实际席位、可用量、额外积分消费上限和自动充值。符合条件的 Standard 和 Premium 席位可先用套餐额度，用完可能继续使用工作区积分。旧版席位规则可能不同。参阅 [Business 费用控制](https://help.openai.com/en/articles/20001155)。本机次数限制不等同于 token 或金额上限。
- 在协同服务端按项目配置 ZM_CODEX_PROJECT_IDS，以免旧协同执行器把这三个岗位的任务交给普通模型。该配置仅在装有对应岗位保护代码的版本生效。它不启动编码，也不关闭其他通道。没有确认服务端保护前，勿将真实开发任务发到原有按量岗位。

## 执行机配置

在解压后的 paperclip-zh-configure 目录运行。先只设 PAPERCLIP_CODEX_CLI 为受信二进制的绝对路径，使用本人正常的 HOME。登录检查只运行版本及登录状态命令，不向模型发送内容。

```sh
node scripts/configure.mjs codex-status
```

missing 只列出缺失的宿主配置名称，空列表也需要在线预览核验。authenticated 表示检测到 ChatGPT 登录。enabled 仅表示本机开关，不能证明管理端、费用设置或模型已经可用。

| 由执行机管理员设置 | 用途 |
| --- | --- |
| PAPERCLIP_URL、PAPERCLIP_COMPANY_ID、PAPERCLIP_TOKEN | [原生管理入口及本人授权](connection.md)。由宿主安全注入，不写入文件、命令或对话。需要能读取本人身份、项目及流程。普通 JeecgBoot 网页不接受这种授权。 |
| PAPERCLIP_PROJECT_ID、PAPERCLIP_CODEX_OPERATOR_ID | 一个项目的 UUID 和真实成员 userId，须与本人身份和该项目的当前岗位绑定一致。 |
| PAPERCLIP_TEST_ROOT、PAPERCLIP_CODEX_FILE | 已审查工作树的绝对目录、一个相对文件名，如 src/cost.mjs。限 UTF-8 普通文件，最多 24 KiB。拒绝链接及 .test. 和 .spec. 文件名。人工核对全文件，敏感信息检查不能代替审查。 |
| PAPERCLIP_CODEX_STATE | 工作树外、本人所有且权限为 0700 的持久目录。所有同一预算的请求共用此目录，不能用临时目录轮换。 |
| PAPERCLIP_CODEX_DAILY_LIMIT | 同一状态目录每天最多启动的 Codex 次数，按 UTC 日期计，默认 1，可设 1 到 20。预留次数后即使失败也计入。当日限额不跨不同机器自动合并。 |
| PAPERCLIP_CODEX_ENABLED、PAPERCLIP_CODEX_APPROVAL | 仅本人确认后由受信宿主为该次进程提供，分别为 1 和此次完整摘要。MCP 参数不能替代这两项。禁止让能自行设置进程环境的 Agent 自批。 |

## 第一步 · 开发 D02

1. 使用 `dev-status` 查询真实案例。须已通过 G01，当前正在 D02 等待开发。先按 [研发操作说明](development.md) 将回归测试绑定到该项目，重现缺陷。
2. 将案例编号、当前版本和单行需求填写为 job.json。以下是虚构示例，正式执行前替换为实际数据。

```json
{
  "caseId": "681c2119-fb77-4f4d-ad22-b35ff2ea4a26",
  "expectedRev": 8,
  "instruction": "对有效线索数大于零的记录，用总消耗除以线索数。消耗 120 元、6 条线索时应返回 20 元。"
}
```

3. 运行预览，核对组织、项目、开发岗位、任务版本、文件名、源码摘要及需求。此步只查询协同和读取本地文件。正式运行会将完整选定文件和需求发给 OpenAI。未取得许可即停止。

```sh
node scripts/configure.mjs codex-preview job.json
```

4. 本人确认内容和费用限制后，宿主仅为此次调用提供启用开关及完整摘要。直接运行模式会重新预览并对比已核准的摘要。常驻 MCP 只保留最近一次任务预览，15 分钟内可用一次。更换宿主授权时先重新连接再预览，核对摘要保持一致。

```sh
node scripts/configure.mjs codex-run job.json "$PAPERCLIP_CODEX_APPROVAL"
```

5. Codex 以低推理强度在临时只读环境运行，禁用搜索、命令工具和子代理。输出限一次可唯一定位的替换。查看状态目录内相应摘要下的 request.json、receipt.json 和 candidate.txt。再次核对原文件与候选摘要，逐行审阅差异。若运行中断或只有 request.json，先查明处理状态和实际用量，禁止自动重试、删除锁或改用按量接口。
6. 人工采纳到隔离工作树后运行真实测试。用 `dev-test` 产生的被测版本摘要进入 D03，不能使用 Codex 文件摘要替代。由独立测试复验后交 G03 人工确认，按正常流程做运维预检和发布审批。

常驻 MCP 工具对应 `zhimai_codex_status`、`zhimai_codex_preview` 和 `zhimai_codex_run`。预览参数在 job.json 三个字段外另含 companyId 与 projectId，运行时再增加 digest 和 approved=true。该通道只读协同记录，写回研发流程仍受独立审批及写入开关限制。


## 第二步 · 测试 D03

开发提交后重新读取工单状态和版本号，使用同一 caseId，更新 expectedRev、instruction 并新增以下字段。不要在后续步骤沿用较早的授权。

```json
{"review":{"step":"D03"}}
```

按 D02 相同步骤预览、确认并运行。执行机须预设 PAPERCLIP_TEST_PROFILE，选定源文件必须在 inputs 内。预览只核对工作树和版本。批准后才在受信目录执行固定回归，采用 Node 只读权限。给 Codex 的输入包含选定源文件、指令和真实测试摘要，不含原始日志。运行结果的 tests 是机器实测，review 是模型意见。模型不能改动测试结论。独立审批端在写回和复核时仍要实际重测，失败要退回开发。

## 第三步 · 运维预检 D04

G03 确认测试通过后，重新读取同一工单和版本号，替换 instruction 与 review。以实际制品的 SHA-256 代替下方示例值。

```json
{"review":{"step":"D04","environment":"staging","artifact":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","rollback":"健康检查失败时切回上一个已验证版本并复核。"}}
```

D04 再次检查本地测试版本与已确认记录。仅发送脱敏需求、测试统计、目标环境、制品摘要和回退方案，不传源码、制品或部署密钥。Codex 不检查实际制品字节或执行部署。两种复核均将 summary、risks、checks 保存在该摘要对应的 review.json。它们只能用作建议，人工核对制品、健康检查方案和回退条件后，在独立审批端办理预检和 G04 发布审批。不得执行模型文字中的命令。

三步都使用相同的 codex-preview 和 codex-run 命令。D02 的 job.json 省略 review，D03、D04 的 review 只能匹配当前步骤。[服务器部署说明](server.md) 包含执行机权限与预算。
