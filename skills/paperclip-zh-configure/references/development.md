# 研发任务操作说明

## 先看运行范围

本包使用 Node.js 24。在解压后的 paperclip-zh-configure 目录执行下面的命令。它会启动内置 MCP，清空组织连接配置，对包内代码跑六项离线回归，返回结果和输入摘要，退出时不保留进程。

```sh
node scripts/configure.mjs self-test
```

处理真实案例时，请在按项目隔离的受信宿主配置连接。不要把真实凭据放进 JSON、提示词或命令行。每套连接仅限一个组织和一个项目。

| 宿主配置 | 用途 |
| --- | --- |
| PAPERCLIP_PROJECT_ID | 原生项目 UUID，匹配当前项目专属的 rd 场景 |
| PAPERCLIP_TEST_ROOT | 已审查的项目源码根目录绝对路径。须有当前回归文件及其依赖 |
| PAPERCLIP_TEST_PROFILE | 可选。由管理员固定项目测试文件与输入清单，未设置时运行智脉计划回归 |
| PAPERCLIP_URL、PAPERCLIP_COMPANY_ID、PAPERCLIP_TOKEN | [连接说明](connection.md)中的原生管理端、组织和已有授权。网页会话不适用 |
| PAPERCLIP_ENABLE_WRITES | 默认为只读。值为 1 的受控宿主才可提交已确认的操作 |
| PAPERCLIP_ENABLE_DECISIONS | 默认禁用。仅限本人处理决策的受控宿主，值为 1 时还需要实际授权和可操作该节点的管理端身份 |

自检仅验证包内代码。默认项目测试会在指定工作树运行固定的 Node 测试文件 deploy/zhimai-iteration/blueprint.test.mjs。测试子进程不继承管理凭据。只在受信任的检出版本上启用。测试代码仍以本机用户权限运行。不要让未审查的分支或外部文件控制测试目录。

## 换一个项目验收

例如验证“消耗 120 元，获得 6 条线索，单条成本应为 20 元”。若该项目已有对应的实现和 Node 测试文件，宿主可将以下 JSON 字符串配置为 PAPERCLIP_TEST_PROFILE。只在宿主进程配置，不能从 MCP 参数传入。

```json
{"name":"lead-cost","tests":["test/lead.test.mjs"],"inputs":["src/lead.mjs"],"minimum":1}
```

tests 填写一至 32 个仓库内的 Node 测试文件，后缀为 .test.mjs、.test.cjs、.test.js 或 .test.ts。inputs 必须列出相关源码、配置与依赖清单，一至 512 个文件。文件必须在工作树内，使用相对路径，不能用软链接。摘要只覆盖测试清单、指定文件和测试文件，未列出的改动无法识别。不同项目分开运行 MCP，并固定各自的项目编号、测试清单和工作树。

minimum 为必须运行的最少用例数。仅接受 Node 24 的平铺 TAP 测试。单次上限 20 秒，输出上限 256 KiB。空文件、跳过、测试期间变更、未达到最少用例数都不能通过。需要其他测试框架或完整构建时，在项目 CI 单独执行并核对。

## 先查进度，再决定下一步

```sh
node scripts/configure.mjs dev-status
node scripts/configure.mjs dev-status <案例UUID>
node scripts/configure.mjs dev-test
node scripts/configure.mjs dev-preview change.json
node scripts/configure.mjs dev-apply change.json <已审阅摘要>
```

替换带尖括号的占位符。dev-test 的退出码为 1 时，查看 JSON 中的 verdict 和 failedChecks。出现错误而没有完整测试报告时，不能提交结论。使用默认套件的开发者要在本地复现第 N 个失败项，可从仓库根目录运行 `node --test --test-reporter=tap deploy/zhimai-iteration/blueprint.test.mjs`。原始诊断不发送到组织。

| MCP 工具 | 传入内容 | 结果 |
| --- | --- | --- |
| zhimai_dev_status | companyId、projectId，可另传 caseId | 默认核对版本、五组岗位与成员绑定，列最近 20 个案例。指定案例后读回当前步骤、版本 rev、被测摘要、交接记录、工单与审批卡编号 |
| zhimai_dev_test | projectId | 本地运行，返回 candidate、用例数、失败编号、结论，不写组织 |
| zhimai_dev_preview | companyId、projectId、change | 只读目标状态，必要时在本地跑测试，返回变更内容及 digest |
| zhimai_dev_apply | companyId、projectId、digest、approved 为 true | 重新核对变更与证据，提交一次后读回。人工决定另需本人确认 |

常驻 MCP 只接受本会话最近 15 分钟内的一次研发预览。命令行新进程先重新预览并核对传入的摘要。若写入回执中断，先按案例编号查询进度。发起请求的 requestId 需要稳定保留，首次启动会创建跟踪工单并触发编排，遇到超时不要换新编号。

ready 表示项目专属流程已启用、五个不同的 Agent 均有相应的有效人工岗位。管理端负责核验具体身份和权限。此结果不能证明模型已接通、设备已在线或负责人员一定是指定的某个人。需要组织管理时先按原有流程安装定义并完成绑定。受人机协同路由管控的案例请在原工作台处理。

## change.json 怎么写

发起新案例用下面的结构。示例编号仅用于说明，每个新任务生成自己的 UUID。合计不超过 500 字。后续操作都要加上从当前进度读出的 caseId 与 expectedRev，后者取最新 rev。

```json
{
  "action": "start",
  "requestId": "20edda59-16be-405e-bf34-1f327cc8d84f",
  "title": "计划预览补齐验收条件",
  "objective": "让审批人区分两个同名任务",
  "acceptance": "只修改目标或验收项时预览应变化，验收项顺序与任务正文相同"
}
```

| 当前步骤 | action | 还需提供的字段 |
| --- | --- | --- |
| D00 产品运营、D01 产品经理 | draft | step、evidence，分别写清用户反馈和产品验收标准 |
| D02 开发 | develop | candidate、evidence，给出实测输入摘要与改动说明 |
| D03 独立测试 | test | candidate。由 MCP 重跑并生成报告，不接受上报的通过数 |
| D04 运维预检 | preflight | candidate、artifact、environment、rollback、evidence，记录实际制品、目标、回滚方法和验证结果 |
| RELEASE 发布记录 | release | artifact、deployed、health、receipt、evidence，分别为批准摘要、实发摘要、pass 或 fail、外部回执编号及证据 |
| D05 产品运营复验 | verify | artifact、evidence，按原始场景核查目标环境 |
| G01、G03、G04、G_RELEASE、G05 | confirm | step、decision、evidence。按当次 options 及实际证据由人决定 |
| 已结束且 awaitingDelivery 为 true | deliver | decision 为 accept 或 return，evidence 写明签收或退回依据 |

candidate 是回归输入集合的 SHA-256，不是 Git 提交编号。artifact 和 deployed 是相应制品文件的 SHA-256。三者均为 64 位小写十六进制。MCP 比对运维提供的摘要和健康检查结论，不会自行调用发布平台或验证回执真伪。evidence 为 5 到 1300 字的单行脱敏事实。

测试失败时，G03 退回 D02。整改后要提交新版本，重跑 D03。G03 通过前再次检查当前工作树。G04 批准只允许进入发布记录步骤。版本不符或健康检查失败时，G_RELEASE 选择异常转人工。G05 可重新分析并回到 D01。最终交付退回后按实际步骤继续。只有 accepted 为 true 才表示该流程已签收。工单状态、模型实际运行、设备送达和生产状态需另行核实。
