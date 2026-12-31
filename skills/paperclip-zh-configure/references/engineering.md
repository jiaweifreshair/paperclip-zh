# 开发、测试、运维预检共用 97API

三个岗位可在同一台受信服务器上依次调用 97API 的 OpenAI 兼容接口，无需登录个人 ChatGPT 或运行 Codex CLI。每次只处理一个项目的一道工序。工程服务只读智脉协同，工作树保持不变。写回、审批和发布另走[研发流程](development.md)。

## 先核对授权和预算

- 97API 及其上游会收到下表所列内容。若只批准三岗各一次虚构示例，使用专门的虚构文件、测试清单和发布计划。不要发送真实源码、真实业务记录或开启正式项目。岗位之间不能调剂授权次数。
- 97API 按量收费。若与通用岗位共用上限 100 美元的密钥，所有使用方合计共用这 100 美元。保留服务商设置的金额上限及 IP 限制。执行端每日次数不会控制金额，也不会统计其他服务的调用。
- 同一状态目录按 UTC 日期合计次数。预留名额后即使测试中断、请求失败或结果不合格也占一次。每次最多请求一次，不重试、不切换模型。核对 97API 用量记录确认实际扣费。

| 岗位 | 发给 97API 的内容 | 负责人核对 |
| --- | --- | --- |
| D02 开发 | 脱敏需求和所选文件全文 | 核对 `candidate.txt` 的差异，人工决定是否采纳 |
| D03 测试 | 指令、所选文件全文、版本摘要、测试套件名、计数、结论和至多 20 个失败序号 | 查看实测 `tests` 和 `review.json` 的建议。原始日志不外发，模型不能改判 |
| D04 运维预检 | 指令、测试版本和通过统计、目标环境、制品摘要、回退方案 | 查看 `review.json` 的风险与检查项，独立核对实际制品。此步不发源码和制品，不操作发布系统 |

## 由宿主配置执行端

使用 Node.js 24，在解压后的 `paperclip-zh-configure` 目录操作。独立工程 MCP 用 `node scripts/mcp.mjs --engineering-only` 启动，只提供检查、预览和运行三个工具。环境由管理员设置，任务文件与 MCP 参数均不得指定凭据、地址、文件路径或执行命令。

| 环境变量 | 设置 |
| --- | --- |
| `PAPERCLIP_ENGINEERING_PROVIDER` | `97api`。使用整套 `PAPERCLIP_ENGINEERING_*` 设置，不要向新进程注入旧 Codex 授权变量 |
| `PAPERCLIP_97API_URL`、`PAPERCLIP_97API_MODEL` | 模板使用 `https://www.97api.com/v1/chat/completions` 和 `gpt-6.3-astra`。适配器还允许 `https://nocfapi.97api.com/v1/chat/completions` 和 `gpt-5.4-mini`。以实际密钥权限为准，变更后重新预览 |
| `PAPERCLIP_97API_KEY`、`PAPERCLIP_TOKEN` | 分别由宿主注入 97API 密钥和本人[原生管理端授权](connection.md)。两者分开保存，不写入命令行、任务或聊天。不能使用 JeecgBoot 网页会话替代 |
| `PAPERCLIP_URL`、`PAPERCLIP_COMPANY_ID`、`PAPERCLIP_PROJECT_ID` | 已授权的 HTTPS 管理端根地址、组织 UUID 和单个项目 UUID |
| `PAPERCLIP_ENGINEERING_OPERATOR_ID` | 当前负责人的 userId，须与本人授权和该项目岗位绑定一致 |
| `PAPERCLIP_TEST_ROOT`、`PAPERCLIP_ENGINEERING_FILE` | 受信工作树绝对路径和其中一个相对源码路径，如 `src/cost.mjs`。人工审阅完整文件。限非空 UTF-8 普通文件，最多 24 KiB，禁止链接和测试文件 |
| `PAPERCLIP_TEST_PROFILE` | 由宿主审核的项目测试清单。D03、D04 必填，D03 所选文件须在 `inputs` 中。三岗使用同一清单 |
| `PAPERCLIP_ENGINEERING_STATE` | 工作树之外、执行账号独占的持久目录，绝对路径，权限 0700。三岗共享它以串行执行和防止重复调用 |
| `PAPERCLIP_ENGINEERING_DAILY_LIMIT` | 1 至 20 的整数。程序默认 1，服务器模板示例为 3 |
| `PAPERCLIP_ENGINEERING_ENABLED`、`PAPERCLIP_ENGINEERING_APPROVAL` | 平时关闭。获准后由可信宿主仅为该次运行提供 `1` 和已核准的完整摘要。不得由 Agent 自批 |

虚构项目的测试清单示例如下。测试代码必须已审查，`inputs` 要覆盖被测文件和依赖。

```json
{"name":"lead-cost","tests":["test/cost.test.mjs"],"inputs":["src/cost.mjs"],"minimum":3}
```

## 逐岗预览和执行

1. 在独立管理端用 `zhimai_dev_status` 核对工单。当前步骤须为 `draft_pending`，已通过 G01，未转人工。每一步重新核对 `caseId` 和当前负责人，将工单的 `rev` 填入 `expectedRev`。按下面的虚构示例准备 `job.json`。D02 省略 `review`，D03 和 D04 只填对应步骤。

```json
{
  "caseId": "681c2119-fb77-4f4d-ad22-b35ff2ea4a26",
  "expectedRev": 8,
  "instruction": "线索数为正时，用总消耗除以线索数。虚构广告消耗 120 元，获得 6 条线索，应返回 20 元。"
}
```

2. 检查配置并预览。状态中的 `authenticated` 仅反映本机配置检查，无法证明密钥在线可用。预览读取协同状态及本机材料，不跑测试、不请求模型。核对组织、项目、岗位、负责人、版本、文件或制品摘要、需求、线路、模型及预算。

```sh
node scripts/configure.mjs engineering-status
node scripts/configure.mjs engineering-preview job.json
```

3. 由负责人确认本次范围后，受信宿主为单次进程注入授权。直接命令会重新预览并核对摘要。若内容或版本变化，暂停并重新审批。

```sh
node scripts/configure.mjs engineering-run job.json "$PAPERCLIP_ENGINEERING_APPROVAL"
```

常驻 MCP 对应 `zhimai_engineering_status`、`zhimai_engineering_preview` 和 `zhimai_engineering_run`。状态参数为空对象。预览在任务字段外增加 `companyId` 和 `projectId`，运行再增加 `digest` 与 `approved=true`。只保留同会话最近一次预览，15 分钟内可用一次。宿主更换授权并重启进程后须重新预览，确保摘要一致。

4. 核对状态目录下以摘要命名的子目录。检查 `request.json`、成功回执 `receipt.json` 和岗位产物。回执的 `usage` 为服务商返回且通过校验的 token 计数，缺失时为 `null`。只有请求记录、遗留运行锁或结果不确定时，先核对执行状态与账单，禁止删锁、换目录或直接补发。不要执行模型建议里的命令。
5. D02 的候选只允许一次唯一匹配的替换。人工审阅采纳后运行 `dev-test`，用其 `candidate` 作为交付版本。D03 更新版本号和指令，增加 `"review":{"step":"D03"}`。批准后在本机只读运行指定回归，再分析实测结果。独立复测失败即退回开发。
6. 同一版本通过测试及 G03 确认后，D04 再次更新版本号和指令，按以下示例替换 `review`。制品摘要使用 64 位小写十六进制 SHA-256。D04 不检查实际制品字节。发布仍需 G04 和独立发布渠道的真实回执。

```json
{"review":{"step":"D04","environment":"staging-demo","artifact":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","rollback":"健康检查失败时切回上一版并复测。"}}
```

## 经批准接入正式项目时

- **协同服务**先在测试环境验证三岗保护代码。设置 `ZM_ENGINEERING_PROVIDER=97api` 和 `ZM_ENGINEERING_PROJECT_IDS`，项目 UUID 使用带连字符的小写格式，多个项目以英文逗号分隔，不加空格。该保护仅阻止通用执行器处理指定项目的三岗任务，不自动调用 MCP。检查目标项目和未选项目，保留产品、产品运营和通用岗位的原配置。
- **服务器单次作业**可参考包内 `assets/server/engineering.env.example` 和 `assets/server/zhimai-engineering@.service`。模板使用 `/opt/zhimai-engineering` 下的程序、独立账号 `zhimai-engineering` 和 `/etc/zhimai-engineering/engineering.env`。模板默认关闭。保留 `PAPERCLIP_ENABLE_WRITES=0` 和 `PAPERCLIP_ENABLE_DECISIONS=0`。仅由管理员通过 systemd 的 `LoadCredential` 分别挂载 `board-token` 与 `97api-key`。
- **每个摘要单独授权**。管理员将已审阅的任务放在 `/etc/zhimai-engineering/jobs/<digest>.json`，目录由 root 持有且组和其他用户不可写，任务文件由 root 持有、执行组只读，建议权限 0640，最多 16 KiB。服务实例 `zhimai-engineering@<digest>.service` 以该摘要作单次授权，不定时轮询。暂停时关闭执行开关并保留协同保护。
