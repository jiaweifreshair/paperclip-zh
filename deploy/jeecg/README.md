# 在 Paperclip 业务流程中配置人机协同

JeecgBoot 和 Paperclip 管理端都作为网页服务运行。JeecgBoot 统一负责登录、组织、部门和角色。管理员在浏览器中点击 JeecgBoot 顶栏的「智能协同」，进入当前公司的 Paperclip「业务流程」，配置人员、岗位和神经节。

员工只用 Nuphos 客户端办理任务。在 Nuphos 登录页选择「使用组织账号办理任务」，或在已有工作区侧栏选择「任务协同」。点击「在浏览器中登录」，在 JeecgBoot 网页登录员工账号，点击「连接客户端」，输入自己电脑显示的 10 位连接码并确认。Nuphos 自动进入「我的任务」。按分工派单、退回、复核或验收，完成后从「验收记录」回看。更换身份时先在网页切换组织账号，再用当前窗口右上角的「切换账号」重新连接。点击「断开并返回」回到原来的页面。客户端不再单独构建组织版，未设置两个站点时不展示组织任务入口。

### 登录和客户端授权

- 网页管理会话只发给本组织协同管理员。员工网页登录只用于确认连接。员工端使用当前公司的任务视图，复用服务端的角色校验、审核和验收记录。
- `server/src/jeecg/device-login.mjs` 在 `/organization/device/` 下处理连接。客户端用 `start` 申请连接，网页用 `approve` 确认短码，客户端用 `claim` 领取独立会话。每个连接码有效 3 分钟、仅可用一次。客户端可在授权前用 `cancel` 取消。接入代理应保留请求来源，并禁止记录请求正文和凭据。
- 网页确认与客户端领取时都会核对组织和成员。管理员身份无法授权员工客户端。客户端仅接收自己的 HttpOnly 会话，退出后清除本地登录状态。JeecgBoot 的密码和登录令牌留在原有登录链路内。连接请求和会话均在单个服务进程内保存，重启后需重新连接。
- 部署时同时更新 JeecgBoot 的 `PaperclipEntry.vue`、对应的 Paperclip 服务及 Nuphos。客户端的 `ZM_ORG_URL` 和 `ZM_ORIGIN` 应分别指向该组织的网页登录站点和 Paperclip 站点。

## 入口和数据

- `ui/src/pages/BusinessFlows.tsx` 保留案卷、神经节、蓝图、资料、治理和团队经验库。案卷可打开对应的协同任务。组织版的神经节创建和编辑共用 `ui/src/features/collaboration/GanglionEditor.tsx`。
- “人员与 Agent”在当前组织内按姓名或部门查找。选择单个神经元或整个神经节，设置负责人、复核人、决策人和协作人。可给一人关联多项资源，也可为同一职责选择多人。派单时另填本次目标。已派任务保留参与人及原始版本，当前权限收回后旧参与人不能继续操作。原待办可移交给仍在岗的同职责人员。
- `server/src/jeecg/server.mjs` 提供组织版入口。`/organization/session` 只接受来自指定组织前端的会话交换。管理员与员工都要经过 JeecgBoot 认证。浏览器只持有当前入口的 HttpOnly 会话标识，服务重启需要重新登录。每个业务请求重新校验成员状态。只有协同管理员通过 bindBoard 建立工作区成员记录，普通成员使用租户对应的工作区范围，组织版没有第二套注册、密码或组织编辑入口。
- `server/src/services/collaboration` 复用插件的流程引擎、交付、事件和决策记忆，`004_jeecg_collaboration.sql` 只引入组织映射、分工和任务流转三张表。自动交付不生成个人签字。普通版沿用原有工作区目录和岗位任职，不使用组织版的测试名单。

## 构建与运行

以下命令从 paperclip-zh 根目录运行。JeecgBoot 集成脚本写入指定的构建副本，会启用系统租户控制、修改默认登录视图并接入原生顶栏。使用适配 JeecgBoot 3.9 的后端和 Vue3 前端副本，按原项目流程编译。新的部署只需 JeecgBoot 和 Paperclip。

```sh
python3 deploy/jeecg/integrate.py --backend "$JEECG_BACKEND_COPY" --frontend "$JEECG_VUE_COPY"
pnpm --dir packages/plugins/plugin-zhimai-org build
pnpm --dir ui build:organization
pnpm --dir server start:jeecg
```

Jeecg 前端构建时设置 `VITE_ZHIMAI_BOARD_ORIGIN` 指向 Paperclip 站点。服务端从进程环境读取设置。联调采用同站点的两个端口。部署时要验证同站 Cookie、反向代理和跨域配置。组织版进程默认监听回环地址，由站点代理转发到 `ZM_PORT`。

| 变量 | 用途 |
| --- | --- |
| `JEECG_URL` | 后端根地址，包含服务上下文，不带尾斜杠 |
| `ZM_ORG_URL` | JeecgBoot 管理前端地址 |
| `ZM_ORIGIN` | Paperclip 组织版站点的源地址 |
| `ZM_TENANT` | 此入口服务的租户编号 |
| `DATABASE_URL` | 已完成 Paperclip 原生迁移的 PostgreSQL 库，连接信息只通过部署环境注入 |
| `ZM_RUNNER` | `statistics` 使用两期销量计算工具。`model` 使用经批准的兼容推理服务，另配 `ZM_MODEL_URL`、`ZM_MODEL` 及所需的 `ZM_MODEL_KEY` |

首次启动由 Paperclip 加载内置的 `zhimai.plugin-org` 插件并执行插件迁移。已有组织需先备份，核对插件版本、迁移记录、目标公司的 UUID、JeecgBoot 签发地址及租户，再在插件的 `jeecg_directory` 建立唯一映射。保留原公司、Agent 和历史案卷。人员授权只使用本租户的有效用户 ID。JeecgBoot 租户角色码为 `zhimai_collab_admin_<租户号>`。原插件中涉及资料编辑和岗位治理的权限仍依照 `org_admins`，授权时使用 `jeecg:<公司UUID>:<用户ID>`，不自动扩大原治理权限。组织登录涉及真实用户时应先验证管理员入口和回退路径。

旧构建命令 `node deploy/jeecg/build.mjs` 同样只构建 `ui/dist-organization`。组织版不再托管单独的工作台。浏览器从组织顶栏进入 `/business-flows`，服务器按已验证的租户跳转至该公司的协作页面。员工业务请求仅限当前组织和分工。服务器拒绝成员访问管理员 API 和实时事件，原有 `/client`、`/api/login`、`/api/captcha` 返回 404。会话在进程内保存，多实例共享会话未验证。

### 独立执行配置和回查

登录组织网页，点击「智能协同」，在「智能神经元 → 选择岗位 → 任务执行配置」中设置协同工具或接入模型。协同任务读取当前岗位的 `runtimeConfig.collaboration`。页面下方的原生运行环境继续服务原生任务。协同模型不会执行原生进程命令或自动加载所有第三方技能。单岗可单独授权，多岗任务先执行成员，再由主协调者汇总。每次退回重做读取最新配置，既往交付保留运行编号和版本。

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

在「业务流程 → 人机协同」为负责人、复核人和决策人分配单岗或神经节。员工通过组织网页确认桌面配对后，在客户端办理任务。管理员在「运行记录」核对最近二十次协同执行，按任务编号和轮次与客户端逐条对照。界面语言从管理端左下角选择。业务数据、人员姓名、指令、模型标识和原始配置保留原文。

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

测试数据只用于本机新建的临时空库。设置 `ZM_LOCAL_TEST=1` 时，员工界面标出演练验收。流程和回执仍实际写入该测试库，严禁连接正式库。测试所用账号、密码、会话和数据库地址不随源码分发。`tests/Seed.java` 生成虚构成员、随机口令文件和测试 SQL。`tests/menu.py` 只选原生菜单与字典。将测试材料放在私有目录中，设置 `ZM_FIXTURE` 指向该目录。正式环境不设置 `ZM_LOCAL_TEST`、`ZM_EMPTY_DEMO`，由 JeecgBoot 校验登录和验证码。

- 空库初始化使用 `ZM_LOCAL_TEST=1`、`ZM_EMPTY_DEMO=1` 和已迁移的回环测试库 `zhimai_flows`。在插件准备完毕后只运行一次 `node deploy/jeecg/tests/prepare.mjs`。
- `node deploy/jeecg/tests/accept.mjs` 验证分工、版本、防重、移交、各交付模式和冻结恢复，会改动虚构账号与联调任务。
- `node deploy/jeecg/tests/show.mjs "$OUT"` 使用独立浏览器会话模拟客户端通信，验证管理配置、网页授权、员工派单、退回重做、复核决策和回看。需要 Chrome 和 Playwright 视频依赖。桌面启动、调用默认浏览器及账号切换需在 Nuphos 实测。
- 在 `server` 目录运行 `node --import tsx --test src/jeecg/device-login.test.mjs`，验证单次授权、超时、取消、身份与组织变化。
- `node deploy/jeecg/tests/receipt.mjs "$OUT"` 读取已录制任务，对照 PostgreSQL 验收和知识记录。
- `node deploy/jeecg/tests/preview.mjs --visible` 用测试账号打开原管理页面，临时浏览器关闭后结束。
