# 在 Paperclip 业务流程中配置人机协同

Paperclip、Ontology Studio 和 Nuphos 各自提供登录表单。用户输入同一个组织账号、密码和四位图形验证码，由应用后台调用 JeecgBoot 校验。人员、部门和角色在 JeecgBoot 的「人员与组织」管理。正式部署和验收步骤见[三项目接入与验收](SHARED-LOGIN.md)。下文的演示账号和准备脚本只适用于隔离测试。

## 项目三岗使用 97API

研发 MCP v2.3.0 将开发、测试和运维预检放在独立执行机上。协同服务只负责阻止这些岗位误用普通协同模型。两个服务要分别配置。

1. 在受信执行机按 [97API 工程执行说明](../../skills/paperclip-zh-configure/references/engineering.md) 配置 `PAPERCLIP_ENGINEERING_PROVIDER=97api`、项目、模型、密钥和用量限制。管理接口要求本人在原生管理端获得授权。JeecgBoot 的浏览器会话不能代替该授权，不要放开公网管理接口。
2. 先在测试环境部署含三岗保护的协同服务。经审批后，在协同服务环境设置 `ZM_ENGINEERING_PROVIDER=97api` 和 `ZM_ENGINEERING_PROJECT_IDS`。名单填写带连字符的小写项目 UUID，多个项目以英文逗号隔开，不含空格。重载配置后分别检查目标项目和一个未选项目。
3. 在目标项目核对岗位键。`rd_dev_`、`rd_qa_`、`rd_ops_` 后接去掉连字符的小写项目 UUID，分别对应 D02 开发、D03 测试、D04 运维预检。包含这些岗位的协同运行会在调用模型或执行统计前停止，并提示负责人到相应步骤使用独立 97API 执行端。未选项目、产品经理、产品运营和通用岗位沿用原配置。
4. 保护开关不会转发请求、启动后台作业或改变普通聊天。各步骤由负责人通过 MCP 分别发起，D04 只做预检，发布须另行审批。不要为同一岗位另配绕过流程的模型或定时作业。
5. 暂停执行时将执行机的 `PAPERCLIP_ENGINEERING_ENABLED` 设为 `0`（旧版配置使用 `PAPERCLIP_CODEX_ENABLED`），保留协同服务的保护。要恢复原路线，先核对旧名单，再移除目标项目并重载。移除最后一个项目时同时取消 `ZM_ENGINEERING_PROJECT_IDS` 和 `ZM_ENGINEERING_PROVIDER`。名单留空或格式错误会阻止依赖该名单的三岗执行。名单命中但提供方缺失或写错时，该项目三岗也会暂停。

### 旧版 Codex 项目

原有项目仍可按 [Codex 编码说明](../../skills/paperclip-zh-configure/references/codex.md) 在执行机确认登录并预览 D02、D03、D04。协同服务沿用 `ZM_CODEX_PROJECT_IDS`，格式与新名单一致。两份名单同时包含某项目时，优先使用新名单的规则。旧名单的其他项目仍显示 Codex 提示。移除最后一个旧项目时取消旧变量。两套配置均未设置时保持原行为。

## 登录和任务办理

- 协同管理员直接打开 Paperclip，登录后进入当前公司的「工作总览」，再从「业务流程」配置人员、岗位和神经节。侧栏的「组织管理」通往 JeecgBoot 门户。
- 本体管理员和已获授权的成员从 Ontology Studio 首页登录，进入各自的工作区。协同管理员角色不会自动授予本体管理权。
- 员工在协同站点的 `/nuphos.html` 或 Nuphos 公司版桌面端直接登录，进入「我的任务」。按分工办理本人任务，完成后从「验收记录」回看。管理员在任务端同样只能办理本人的任务。
- 各应用直接登录后可以独立退出。即使在同一浏览器使用 Paperclip 和 Nuphos 网页，退出其中一个也不影响另一个。

### 门户兼容和桌面版

JeecgBoot 顶栏仍提供「智能协同」「本体工作台」和「连接 Velaris」。从顶栏进入的应用可复用现有门户登录。注销门户令牌会影响使用该令牌的会话。门户旧书签由 `render.py` 生成的代理配置转到各应用登录页。

公司版桌面端设置 `ZM_LOGIN_POLICY=jeecg`，由主进程调用 `/organization/device/captcha` 和 `/organization/device/login`，无需浏览器配对。普通版保留个人登录和原工作区。桌面端的 `ZM_ORG_URL` 和 `ZM_ORIGIN` 分别指向 JeecgBoot 门户和 Paperclip 站点。

普通版可选的「任务协同」入口和旧客户端仍支持配对。`server/src/jeecg/device-login.mjs` 在 `/organization/device/` 下处理连接。客户端用 `start` 申请连接，在门户用「连接 Velaris」确认本人电脑上的 10 位连接码，对应 `approve`。客户端用 `claim` 领取会话。每个连接码有效 3 分钟、仅可用一次，可在授权前用 `cancel` 取消。断开后门户保留原登录状态。

## 入口和数据

- `ui/src/pages/BusinessFlows.tsx` 保留案卷、神经节、蓝图、资料、治理和团队经验库。案卷可打开对应的协同任务。组织版的神经节创建和编辑共用 `ui/src/features/collaboration/GanglionEditor.tsx`。
- “人员与 Agent”在当前组织内按姓名或部门查找。选择单个神经元或整个神经节，设置负责人、复核人、决策人和协作人。可给一人关联多项资源，也可为同一职责选择多人。派单时另填本次目标。已派任务保留参与人及原始版本，当前权限收回后旧参与人不能继续操作。原待办可移交给仍在岗的同职责人员。
- `server/src/jeecg/server.mjs` 提供组织版入口。`/organization/session` 只接受来自指定组织前端的会话交换。管理员与员工都要经过 JeecgBoot 认证。直接登录时，浏览器只持有当前入口的 HttpOnly 会话标识，服务重启需要重新登录。每个业务请求重新校验成员状态。只有协同管理员通过 bindBoard 建立工作区成员记录，普通成员使用租户对应的工作区范围，组织版没有第二套注册、密码或组织编辑入口。
- `server/src/services/collaboration` 复用插件的流程引擎、交付、事件和决策记忆，`004_jeecg_collaboration.sql` 只引入组织映射、分工和任务流转三张表。自动交付不生成个人签字。普通版沿用原有工作区目录和岗位任职，不使用组织版的测试名单。

## 构建与运行

先按[构建副本](SHARED-LOGIN.md#构建副本)导出 JeecgBoot 和 Paperclip 并安装接入文件。`--minimal` 保留 JeecgBoot 原生登录，启用系统租户控制，接入组织首页和顶栏。`--board` 和 `--nuphos-backend` 将 Nuphos 组织任务服务打包到 Paperclip 副本中。编译相应的 JeecgBoot 后端和 Vue3 前端，按[发布准备](SHARED-LOGIN.md#发布准备)配置环境后，从 Paperclip 构建副本根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm --dir packages/plugins/plugin-zhimai-org build
pnpm --dir ui build:organization
pnpm --dir packages/db migrate
pnpm --dir server start:jeecg
```

Jeecg 前端构建时设置 `VITE_ZHIMAI_BOARD_ORIGIN` 和 `VITE_ZHIMAI_STUDIO_ORIGIN`，分别指向 Paperclip 和 Studio 站点。服务端从进程环境读取设置。部署时验证同站 Cookie、反向代理和跨域配置。禁止记录登录正文、密码、验证码和令牌。组织版进程默认监听回环地址，由站点代理转发到 `ZM_PORT`。

| 变量 | 用途 |
| --- | --- |
| `JEECG_URL` | 后端根地址，包含服务上下文，不带尾斜杠 |
| `ZM_ORG_URL` | JeecgBoot 管理前端地址 |
| `ZM_ORIGIN` | Paperclip 组织版站点的源地址 |
| `ZM_TENANT` | 此入口服务的租户编号 |
| `DATABASE_URL` | 已完成 Paperclip 原生迁移的 PostgreSQL 库，连接信息只通过部署环境注入 |
| `ZM_RUNNER` | `statistics` 使用两期销量计算工具。`model` 使用经批准的兼容推理服务，另配 `ZM_MODEL_URL`、`ZM_MODEL` 及所需的 `ZM_MODEL_KEY` |

首次启动由 Paperclip 加载内置的 `zhimai.plugin-org` 插件并执行插件迁移。已有组织需先备份，核对插件版本、迁移记录、目标公司的 UUID、JeecgBoot 签发地址及租户，再在插件的 `jeecg_directory` 建立唯一映射。保留原公司、Agent 和历史案卷。人员授权只使用本租户的有效用户 ID。JeecgBoot 租户角色码为 `zhimai_collab_admin_<租户号>`。原插件中涉及资料编辑和岗位治理的权限仍依照 `org_admins`，授权时使用 `jeecg:<公司UUID>:<用户ID>`，不自动扩大原治理权限。组织登录涉及真实用户时应先验证管理员入口和回退路径。

旧构建命令 `node deploy/jeecg/build.mjs` 同样只构建 `ui/dist-organization`。组织版不再托管单独的工作台。浏览器登录协同后进入 `/<prefix>/dashboard`。Nuphos 网页使用独立的 `/nuphos-api/` 任务接口。员工业务请求仅限当前组织和分工。服务器拒绝成员访问管理员 API 和实时事件，原有 `/client`、`/api/login`、`/api/captcha` 返回 404。会话在进程内保存，多实例共享会话未验证。

### 独立执行配置和回查

登录 Paperclip，在「智能神经元 → 选择岗位 → 任务执行配置」中设置协同工具或接入模型。协同任务读取当前岗位的 `runtimeConfig.collaboration`。页面下方的原生运行环境继续服务原生任务。协同模型不会执行原生进程命令或自动加载所有第三方技能。单岗可单独授权，多岗任务先执行成员，再由主协调者汇总。每次退回重做读取最新配置，既往交付保留运行编号和版本。

模型目录通过服务端环境变量 `ZM_MODEL_CATALOG` 配置为数组。下列条目仅为格式示例，请替换成已批准的实际服务。网页只读取标识、服务商和模型名。密钥由服务进程读取，禁止把密钥写入指令、参考知识或版本库。

```json
[{
  "id": "sales",
  "provider": "approved",
  "model": "example-model",
  "url": "https://model.example.test/v1/chat/completions",
  "keyEnv": "SALES_MODEL_KEY"
}]
```

目录别名须唯一。未设置独立配置的岗位按原生模型标识匹配目录，未指定时继承部署默认值。指定模型不可用、达到预算或输出被截断时不提交成果。已产生的模型用量按运行编号去重入账。可选单价字段 `inputCentsPerMillion`、`outputCentsPerMillion` 的单位均为每百万词元的美分数，未提供时标记为未定价。

在「业务流程 → 人机协同」为负责人、复核人和决策人分配单岗或神经节。员工在 Nuphos 网页或桌面端登录后办理任务。管理员在「运行记录」核对最近二十次协同执行，按任务编号和轮次与客户端逐条对照。界面语言从管理端左下角选择。业务数据、人员姓名、指令、模型标识和原始配置保留原文。

组织管理员只能在绑定的公司中管理神经元。已停用或只读的成员关系不能经网页登录升级。部署前备份数据库与网页构建，核对绑定关系。回退需同时切换到兼容相同配置格式的服务端和前端版本，恢复备份前先另外备份新增的演练记录。

### 组织版商家和交付管理

组织管理员从「业务流程 → 人机协同」进入以下页面。应用升级前先备份组织库，确认插件已应用 `005_managed_merchants.sql`。升级保留全部旧案卷，默认不推断商家。此处使用当前已绑定的组织库，不读取旧版单机演练台账。

- 「商家管理」按组织登记商家，指定一位有效成员为运营负责人。停用后保留关联和历史任务。新增任务时，负责人在客户端选取本人负责的有效商家。选择商家不会授予神经元或任务的额外权限。
- 「任务中心」按商家、发起人、参与神经元、状态或关键词筛选。点击任务编号回到轨迹和验收依据。点击商家名称可更正归属，只能关联发起人负责的有效商家。调整单独记入审计事件，原交付、复核、验收和轮次保持不变。
- 「交付校验」检查当前轮次的岗位回执、汇总、销量复算和必要的复核验收依据。缺少版本回执的旧案卷会标为待核。文案是否适合投放仍由人判断。
- 「人效统计」在筛选结果内按发起人计数。按任务、运行编号、商家和神经元各自去重，重做不增加任务数。已交付含验收和自动交付，首轮交付率为一轮完成的数量除以已交付数。这里统计工作量和返工情况，不推算节约工时或经营收益。

### 本机皓湖演练

[商家管理、任务流转与人效口径](haohu/README.md) 包含批量录入说明、原生工单交付校验、部署与回退步骤。

本机 43129 为已有私有工作区的演练部署，仅在指定回环地址和显式开关下使用 `haohu-trial.mjs`。这条路径使用已有 Agent、原案卷和本机演练数据，模拟验收仅记录在本机。请将 43129 限定在原有受信任的本机连接内。多人部署使用上文的组织版服务器和正式租户映射，不可将演练入口当作面向员工开放的认证服务。

## 隔离测试

应用登录、验证码、租户和会话隔离测试见[自动复测](SHARED-LOGIN.md#自动复测)。下列旧版联调脚本使用的测试数据只用于本机新建的临时空库。设置 `ZM_LOCAL_TEST=1` 时，员工界面标出演练验收。流程和回执仍实际写入该测试库，严禁连接正式库。测试所用账号、密码、会话和数据库地址不随源码分发。`tests/Seed.java` 生成虚构成员、随机口令文件和测试 SQL。`tests/menu.py` 只选原生菜单与字典。将测试材料放在私有目录中，设置 `ZM_FIXTURE` 指向该目录。正式环境不设置 `ZM_LOCAL_TEST`、`ZM_EMPTY_DEMO`，由 JeecgBoot 校验登录和验证码。

- 空库初始化使用 `ZM_LOCAL_TEST=1`、`ZM_EMPTY_DEMO=1` 和已迁移的回环测试库 `zhimai_flows`。在插件准备完毕后只运行一次 `node deploy/jeecg/tests/prepare.mjs`。
- `node deploy/jeecg/tests/accept.mjs` 验证分工、版本、防重、移交、各交付模式和冻结恢复，会改动虚构账号与联调任务。
- `node deploy/jeecg/tests/show.mjs "$OUT"` 使用独立浏览器会话模拟客户端通信，验证管理配置、网页授权、员工派单、退回重做、复核决策和回看。需要 Chrome 和 Playwright 视频依赖。公司版直接登录、普通版浏览器配对和账号切换需分别在 Nuphos 实测。
- 在 `server` 目录运行 `node --import tsx --test src/jeecg/device-login.test.mjs`，验证单次授权、超时、取消、身份与组织变化。
- `node deploy/jeecg/tests/receipt.mjs "$OUT"` 读取已录制任务，对照 PostgreSQL 验收和知识记录。
- `node deploy/jeecg/tests/preview.mjs --visible` 用测试账号打开原管理页面，临时浏览器关闭后结束。

### 为「通用」岗位接入服务端文本模型

网页对话和协同任务可以共用服务端配置的模型。使用者通过组织账号登录，无需在个人设备上安装模型客户端。

- 用 `ZM_COMPANY_ID` 和 `ZM_CHAT_AGENT` 指定组织与现有 General 草稿的 UUID，`ZM_CHAT_MODEL` 填模型目录中的 ID。其他岗位继续使用各自的运行方式。
- `ZM_MODEL_CATALOG` 是 JSON 数组。每个条目给出 `id`、`provider`、`model`、HTTPS 聊天接口 `url` 和服务端凭据变量名 `keyEnv`。密钥通过服务配置注入，避免写入代码、岗位配置或日志。97API 的 www 线路使用 gpt-6.3-astra 时，岗位指令采用 developer 消息，用户内容保留 user 角色。
- 在 server 目录用协同服务身份执行 `node --import tsx src/jeecg/activate-model-agent.mjs --check`。这会检查草稿和组织状态，使用虚构积分题发起一次计费调用。确认检查通过、入口已加载相同配置后，运行相同命令并将参数换为 `--apply`。它只提交首次启用申请和组织岗位登记。需要审批、已经绑定或手动暂停的岗位不会被此命令激活。
- 确认生命周期进入 ready、岗位空闲或运行中、组织登记生效，再从网页向「通用」发送虚构问题并核对回复。不能用登录页返回 200 代替对话验收。
- 站内对话会将当前文本及同一会话最近最多八条历史消息发给配置的服务商，单条历史文本最多取 2500 个字符。请先脱敏。此模式不读取附件、不执行命令。计费上限请在模型服务商设置，未配置价格时不应把费用未估算理解为免费。
