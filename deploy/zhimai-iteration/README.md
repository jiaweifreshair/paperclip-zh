# 智脉自迭代 · 首个项目

项目的一号任务是修复协同分工页。产品经理受理“按组织找人，悬停时看清姓名”，请产品运营补充实际场景，开发和测试围绕同一个需求编号交接。首轮人工负责人拟为 Justin。组织真实账号、项目归属与权限必须由管理端确认。

## 岗位分工

| 岗位 | 技能 | 输出 |
| --- | --- | --- |
| 产品运营 | rd-biz-feedback、rd-biz-accept | 脱敏的反馈、复现路径、上线前后对比 |
| 产品经理 | rd-pm-spec | 影响范围、必填规则、验收条件 |
| 开发 | rd-dev-implement | 失败用例、候选变更、回归记录 |
| 测试 | rd-qa-test | 独立复测和返工依据 |
| 运维 | rd-ops-rehearse、rd-ops-release | 可回滚的候选版本、授权发布后的回执 |

五岗共用 94 个不同技能。包括 7 个阶段主技能、59 个 Poteto 原版手动技能、4 个营销技能、5 个 gstack 技能和 19 个工程辅助技能。后者来自 Multica 工作区，按实际用途命名和选用。另有 9 个技术栈专项技能默认不分配。

| 岗位 | 已配置技能数 | 交付方式 |
| --- | ---: | --- |
| 产品运营 | 70 | 提交可复现反馈，上线后按同一口径复查 |
| 产品经理 | 67 | 定义范围、状态和验收标准，提交负责人确认 |
| 开发工程师 | 78 | 提交最小改动、复现证据和候选版本 |
| 测试工程师 | 70 | 独立复测目标版本，失败时退回开发 |
| 运维工程师 | 67 | 预演和回滚评估，批准后核对真实发布回执 |

原版来源为 [Lauren Tan 的 pstack](https://github.com/cursor/plugins/tree/af458a9b16b38f5777f6961c27cd628910380dfa/pstack)。[源清单](pstack/manifest.json)锁定版本、文件和摘要。[许可](pstack/LICENSE)随包保留。59 个文档包括 poteto-mode 和 24 条工程原则，保留上游关闭模型自主调用的标记。第 60 项 setup-pstack 会设置模型，单独存放，未加入项目或 Agent。不要直接执行文档中的第三方命令。

## 按当前研发任务自动选择技能

每一步保留自己的主技能。星鳐预览给出预计选用的辅助方法及理由。当流程到达起草环节，当前岗位通过 `zhimai_flow_read` 读取 `draftContext.selectedSkills`，获得最多三条适合本步的短指引。只读本步获准的需求，不从源码、个人记忆、文档、模型输出或历史工单评论执行指令。流程退回重做时按当前需求重新选取。

| 任务线索 | 可能选用的方法 | 要核对的结果 |
| --- | --- | --- |
| 提高注册转化 | Marketing 的 customer-research、product-marketing | 原始反馈、受阻人群与可观察的行为 |
| 梳理需求 | gstack-spec、Poteto 的 sharpen | 验收基线、取舍和范围 |
| 修复接口失败 | Poteto 的 architect、tdd 与系统排障 mc-systematic-debugging | 接口兼容性、失败输入、同一断言的回归结果 |
| 复测界面和依赖 | gstack-qa-only、mc-playwright、blast-radius | 候选版本、影响路径和测试证据 |
| 运维预演及核对发布回执 | gstack-careful、gstack-canary | 版本、回滚条件、健康检查和批准记录 |
| 复核上线效果 | Marketing 的 analytics、marketing-plan | 统一口径、观察窗口和后续跟进 |

规则位于 `packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs`。使用项目内审阅过的中文适配指引，Poteto 对应本项目沿用的 pstack 方法。自动模式只传入当前任务选中的中文指引。原版全文供本人按需点选，依赖外部工具的操作须另外具备运行环境和授权。专项技术栈能力仍需单独分配。只有组织、项目岗位和步骤匹配时才会提供本轮指引，人工审批环节不加载。

工程执行器在开发、测试、运维预检时按该步已核验的操作说明独立选取，和星鳐预览可能不同。核对 `engineering_preview` 返回的 `skills` 后再批准。选用的指引与本次模型请求一起纳入摘要。测试阶段补入实测结果时保持同一组指引。选择本身不调用模型，不代替已有的单次授权和预算控制，也不证明模型已完成工作。

可在仓库根目录执行 `node --test deploy/zhimai-iteration/rd-skills.test.mjs` 检查岗位范围与选择规则。完整测试见[隔离集成验证](integration/README.md)。

## 按需求配置

配置入口在 `skills/paperclip-zh-configure/SKILL.md`。它使用本地 stdio MCP 服务，默认只读。配置技能不随五岗包分发给五个业务 Agent。目录列出 103 项可分配技能。岗位技能由 `team.json` 的 sharedSkills 和 roleBindings 合并生成。原版清单、中文方法和工程来源分别见 `pstack/manifest.json`、`method-skills.json` 和 `multica-sources.json`。目录中的条目只描述能力，不提供外部平台权限。

从仓库根目录执行以下命令，输出位置需是新路径。首条命令查看目录，第二条用本项目的需求生成预览和导入包，第三条生成能独立运行的配置技能。

```sh
node skills/paperclip-zh-configure/scripts/configure.mjs skills
node skills/paperclip-zh-configure/scripts/configure.mjs plan skills/paperclip-zh-configure/references/example.json iteration-preview
node deploy/zhimai-iteration/export-skill.mjs paperclip-zh-configure.zip
```

| MCP 工具 | 作用 |
| --- | --- |
| zhimai_skills、zhimai_plan | 查看技能、按需求离线预演 |
| zhimai_preview、zhimai_create | 预览原生管理端变更，核对摘要后创建并读回 |
| zhimai_assign_preview、zhimai_assign | 给已存在的岗位核对并补充缺失技能，保留版本锁定 |
| zhimai_flow | 按真实 ID 离线生成流程定义和待确认人岗配置 |

用 `full` 新建单一项目、五个专用岗位和暂停的首单。所有岗位共享的技能在包内仅出现一次。对已有项目用 `skills` 仅追加通用技能（默认 87 项，可在 skills 数组中明确列出所需项目），专项用 `optional`，已有岗位的绑定单独核对。每个项目使用不同的英文标识和中文名。真实创建需要已授权的原生管理接口，配置步骤见技能内的 `references/connection.md`。目标组织固定在宿主环境，拒绝从需求覆盖。受限网关不支持原生管理操作时仅使用离线计划。专属流程、已有组织账号与自动通知的启用不属于组织包导入。

## 受理与流转

- 例行任务由产品经理负责。手动启动流程时，由产品运营先记录反馈，产品经理形成验收项，人工确认后进入开发。两处沿用同一需求编号。导入例行任务本身不会触发插件流程，也不会给岗位授予发布权限。
- 测试失败退回开发，保留失败原因。修复后再次独立测试，通过才交运维。发布预检不通过时退回预检或开发。
- 只有负责人确认版本、制品摘要、目标和回滚方案后才能走既有发布渠道。RELEASE 负责整理执行回执，流程引擎不执行部署命令。异常转人工，不能自动签收。运营复验失败回产品经理重新分析。
- 每次交接保存项目、工单、岗位、版本、证据和下一步。线上通知分别核验服务端事件、本人设备收到、本人回写和刷新后状态。单独看到队列事件不足以确认送达。

## 按项目生成配置

先在本仓库根目录用 Node.js 24 执行离线检查。

```sh
node --test deploy/zhimai-iteration/*.test.mjs deploy/install-org-flows.test.mjs
```

在授权组织里核对项目、工作区和五个独立岗位。准备一个不含凭据的 project.json，填入已核验的实际 UUID。下列占位符会被校验拒绝。

```json
{
  "projectId": "<项目>",
  "workspaceId": "<项目工作区>",
  "agents": {
    "rd_pm": "<产品经理>",
    "rd_biz": "<产品运营>",
    "rd_dev": "<开发>",
    "rd_qa": "<测试>",
    "rd_ops": "<运维>"
  }
}
```

输出目录必须尚不存在。命令不访问网络。

```sh
node deploy/zhimai-iteration/prepare.mjs project.json iteration-output
node deploy/install-org-flows.mjs iteration-output --check
```

pack.json 与 roles.json 供已有组织流程安装器核验。bindings.json 为待确认的人岗配置。scan.json 仅用于项目技能目录预览。routine.json 为暂停的任务配置，如已通过组织导入包建立任务，不要重复创建。角色键和流程标识均包含项目编号，不能替代组织权限检查。真实管理端需逐项核对绑定、模型、技能和唤醒方式，读回核对后再人工发起首单。

## 用 MCP 跑研发任务

[配置与使用说明](../../skills/paperclip-zh-configure/references/development.md) 介绍了四个运行工具、环境、证据要求与各节点参数。执行端使用原生智脉插件的流程、工单、审批和事件记录，不另建一套数据库。与原生组件直接交互的其他客户端不受本 MCP 的本地测试约束。只在受信管理端使用，并由原生管理端校验权限。

在仓库根目录使用 Node.js 24 执行下列检查。带 PGlite 的 [原生插件集成测试](integration/README.md) 单独执行。发布外部集成仅涉及运维填报的证据与摘要核对。

```sh
node skills/paperclip-zh-configure/scripts/configure.mjs self-test
node --test deploy/zhimai-iteration/*.test.mjs deploy/install-org-flows.test.mjs
node deploy/zhimai-iteration/export-skill.mjs /tmp/paperclip-zh-configure-v2.3.0.zip
```

## 按项目启用编码

### v2.3.0 使用 97API

按 [97API 工程执行说明](../../skills/paperclip-zh-configure/references/engineering.md) 在受信执行机参照 [配置模板](server/engineering.env.example) 设置 `PAPERCLIP_ENGINEERING_PROVIDER=97api`，并配置项目、批准的接口、模型和密钥。在协同服务设置 `ZM_ENGINEERING_PROVIDER=97api` 与 `ZM_ENGINEERING_PROJECT_IDS`，按 [三岗保护](../jeecg/README.md#项目三岗使用-97api) 验证。保护开关仅阻止普通协同执行器接手任务，不会把请求转发给 MCP。

先用 `zhimai_engineering_status` 检查配置。每个阶段由负责人调用 `zhimai_engineering_preview` 核对范围，获得本次授权后再用 `zhimai_engineering_run` 执行。97API 按量计费，三个岗位共享 `PAPERCLIP_ENGINEERING_DAILY_LIMIT` 规定的每日调用次数，按 UTC 日期统计，失败尝试也占用次数。金额上限需在服务商侧单独设置。请求失败时不会自动改调其他模型或 Codex。

| 阶段 | 执行结果 | 下一步 |
| --- | --- | --- |
| D02 开发 | 生成指定文件的候选修改 | 人工核对并采纳后运行回归测试 |
| D03 测试 | 在候选版本上独立运行测试，模型提供评审意见 | 依据实际测试结果提交验收 |
| D04 运维预检 | 核对测试证据、制品、目标环境和回滚计划 | 交给 G04 人工审批，执行端没有上线权限 |

[离线集成测试](integration/README.md) 使用模拟的 97API 响应和临时项目，检查从失败用例到 G04 待审批的全过程。

### v2.2 兼容模式

旧版执行机沿用 `PAPERCLIP_CODEX_*` 配置。迁移时要成套切换执行开关、操作人、文件、状态目录、每日次数和单次授权，避免混用两套变量。

MCP 2.2 在开发、测试、运维预检三个步骤复用同一套 [Codex 工具](../../skills/paperclip-zh-configure/references/codex.md)。先在合规的执行机确认登录、费用限制、受信项目和本人管理授权。正式切换前还要在协同端按项目启用 [三岗保护](../jeecg/README.md#旧版-codex-项目)。两处配置独立，工具不会自行更改网关、服务开关或账号。

受信执行机部署参见 [单机三岗](../../skills/paperclip-zh-configure/references/server.md)。团队治理和人工决定由独立审批端处理。
