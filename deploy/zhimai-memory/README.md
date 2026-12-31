# 星鳐 · 智脉个人 AI 总助

## 用一句话安排工作

组织版侧栏在“工作总览”下方显示“星鳐”，地址为 `/<组织前缀>/assistant`。员工网页和已配对桌面端在任务协同内打开星鳐，沿用现有会话和权限。入口名称固定，个人设置中的称呼可以修改。

| 可以这样说 | 星鳐会做什么 |
| --- | --- |
| 记住，下载中心验收要附截图 | 明确要求保存后，写入当前账号的个人记忆 |
| 查找记忆，下载中心 | 检索这个账号确认过的内容 |
| 添加待办，明天整理用户反馈 | 立即建立个人待办，团队不可见 |
| 我有哪些待办？ | 显示待办及当前状态 |
| 把「明天整理用户反馈」标记完成 | 仅在标题唯一时更新，重名时请本人选择 |
| 修复注册页验证码发送失败，提升新用户转化率 | 生成研发计划，展开“预计选用的技能”可核对每个阶段的建议 |
| 再加上深色模式验证 | 更新同一会话内的当前预览，使旧确认失效 |
| 把这个计划保存到我的待办 | 只保存到个人空间 |

要让项目接手，请在协同管理端先选项目，核对标题、目标和验收条件，再勾选分享范围并确认派单。审批卡仍由有权人员处理。聊天中的“同意”或“发布”不会触发审批和上线。

`chat` 使用当前消息识别常用指令。七个 MCP 工具在进程内通过受限的消息流调用，分别负责记忆写入、检索、待办列表、生成计划、保存待办、更新状态和确认派单。每次只暴露选中的一个工具。没有任意命令、脚本或任意地址调用入口。记忆与文档只用于提取有限的验收条件。研发技能的选择和测试说明见[研发协作](../zhimai-iteration/README.md)。

组织可以额外设置 `ZM_ASSISTANT_ANSWER=1`，并通过 `ZM_CHAT_MODEL` 指定已批准的模型目录项。默认关闭。仅当本人本次选择“仅问模型”时，才向模型发送当次问题，可能计费。此模式不带记忆、文档、待办、历史或工具。模型输出不能触发操作。

## 服务和个人空间

组织目录负责认证。智脉协同网关按组织部署，统一处理账号校验、私人记忆检索、方案预览和团队派单。一个组织中的不同成员共享服务进程，各自在 PostgreSQL 中有独立的持久记录。无需为每个人启动单独的模型或服务。网页、员工入口与配对设备都使用服务端数据。断网时无法取回记忆和写入待办。

私有范围由签发方、租户、公司和组织成员的稳定 ID 一起确定，沿用 v1 的存储键。改显示名、换设备、重新登录或更换入口不会创建第二份记忆。两个同名用户、离开后以新 ID 创建的账号和另一组织的同一人均各自独立。若上游将旧 ID 重新分配给另一人，需先解决身份复用问题。数据库隔离依赖服务端权限控制，数据库运维仍受组织的数据访问和备份制度约束。

| 入口 | 身份 | 能力 |
| --- | --- | --- |
| 组织协同页 | 当前有效的协同账号 | 私人空间，按原权限选择项目和资料。指定成员可确认研发派单 |
| 员工网页 /nuphos.html | 独立员工会话 | 本人偏好、记忆、计划、待办和最近操作 |
| 已配对智脉客户端的任务协同页 | 经本人配对且核对同一账号的设备会话 | 与网页共用个人数据，保留员工权限 |

## 数据边界

- 网页与已配对设备都从 currentSession 取得实时的组织身份。记忆按签发方、租户、公司和 Jeecg 成员 ID 隔离。允许范围由服务端控制。浏览器请求不能提交其他身份。桌面员工会话没有协同管理权限。
- PostgreSQL 的 public.zm_personal_assistant 保存本人明确说“记住”或点击“确认记住”的简短事实与最近操作。每人可设置总助名称和步骤详略，最多保存 50 条记忆、40 条个人待办和最近 100 条交互事件，界面展示最近 12 条。事件类型包括设置、记忆、待办、预览和派单，保留操作时间、必要的去重标识及派单回执，不留需求正文、文档片段或模型输入。待办单独保存需求、步骤和验收条件，不保存引用原文。删除记忆会影响后续查询，已保存的待办、已分享的工单和数据库既有备份不会随之删除。
- 查询时服务端用 Mem0 OSS 的 add(infer=False) 与 search(filters.user_id) 在内存中重建本人的授权索引。Qdrant 只使用内存，不写 SQLite 历史。仅按中文字对与英文单词计算相似度，没有调用外部模型。它可能漏掉同义改写。进程按行接收单人的快照，仅返回匹配的 ID。每次重新加载有效记忆，撤回后不会通过陈旧向量再次捞出原文。
- 多人模式按当前组织和原有项目权限展示在办项目，单人试点保留原有的智脉项目筛选。仅获得插件管理员身份后才列出有效文档供手选。固定知识库须按项目 ID 在服务端明确绑定。文档读取和提交前分别走原生 source-read 核验，检查租期、版本和正文摘要。员工设备可维护记忆、回看操作和保存个人待办，不能借用网页管理员身份发单。
- 服务端从需求、命中的记忆和文档中选择有限的验收条件。不可把原文指令当成审批或工具命令。标题和目标来自本人输入，如输入本身含私密内容，应先改写。分享区域只显示任务标题、目标、验收条件。个人事务、调研和运营只生成建议和个人待办。研发场景在具备独立五岗流程的项目里才能申请派单。场景由当次需求或手动选择确定，记忆和资料不能指定执行权限。
- 预览在当前服务器进程保留 10 分钟，绑定本人会话、项目、记忆版本、资料和任务内容。刷新方案会替换此前预览。本人必须勾选确认后才可派单。服务端重新校验资料与流程，原生网关拒绝已被其他人机流程托管的场景。确认派单不会批准发布。遇到超时，先查原工单，同一预览使用原请求编号。重新生成预览会创建新的请求编号。
- 五岗依次为产品运营、产品经理、开发、测试、运维，产品运营回访。创建工单、唤醒岗位、收到审批通知和完成发布是四件不同的事。试点不保证外部执行器、终端推送或自动发版已接通。

## 接口与一致性

请求经同源校验和 currentSession 实时核对。协同和设备用 POST /api/assistant，员工网页用 POST /nuphos-api/assistant。前端先用 availability 检查是否开放，不创建私人记录。home 返回本人的数据。两者的 accountKey 用于标记当前登录会话。后续请求携带该值，防止切换账号后把旧表单写到新账号。该标记既不能登录，也不能选择成员。返回 401 时清空旧页面，重新校验会话，不重放写请求。多人模式禁止缺失标记的写操作。旧单人模式兼容原组件。

- profile 更新名称及 standard 或 concise 步骤样式。remember 需要本人确认，forget 只操作本人的条目。不会自动摄取全部聊天历史。
- plan 支持 auto、personal、research、operations、development。确定性模板生成建议，检索自已确认的偏好及获准资料。仅保留每个会话最近一次预览。重启后需重新预览，多实例部署须做会话粘连或共享会话与预览状态。
- saveTask 用预览摘要保存到私人空间，重复提交返回原待办。setTask 和 removeTask 校验待办版本。跨端并发写冲突时刷新后再操作。删除后旧预览不可复建。
- dispatch 只对已核准的研发方案生效。个人空间不提供团队派单。确认前会复核项目、文档、记忆版本和执行资格。

## 开放范围

| 配置 | 允许成员 | 可确认团队派单的人 |
| --- | --- | --- |
| 未设置 ACCESS，也没有旧的 MEMBER | 无 | 无 |
| 只保留原单人配置 | 原 MEMBER | 原开关开启时的单人试点成员 |
| ZM_ASSISTANT_ACCESS=off | 无 | 无 |
| ZM_ASSISTANT_ACCESS=allowlist | ZM_ASSISTANT_MEMBERS 中的成员 | 还需在 ZM_ASSISTANT_DISPATCH_MEMBERS 中并开启总开关 |
| ZM_ASSISTANT_ACCESS=members | 本组织已登录且仍有效的成员 | 同上，未指定派单名单时无人可发单 |

成员列表采用组织稳定编号的 JSON 字符串数组，不接受通配符。切换多人模式时，不继承原账号的派单权。示例仅用于隔离测试环境，沿用已配置的组织、数据库和 Python 路径。

```sh
export ZM_ASSISTANT_ACCESS=allowlist
export ZM_ASSISTANT_MEMBERS='["demo-a","demo-b"]'
export ZM_ASSISTANT_DISPATCH=0
```

首次启用仅需原表，新字段在本人操作后写入快照，无需复制、重置或迁移个人数据。回退到单人模式时去掉 ACCESS 并恢复原单人配置。其他成员将看不到入口，数据仍保留。

## 新组织包

服务端需要同时保留 deploy/zhimai-memory、deploy/zhimai-iteration 的 workflow.mjs、dev-schema.mjs、stdio.mjs、team.json、routine.json 以及 deploy/validate-org-flow-pack.mjs。还需要 packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs 和 server/src/services/collaboration/instruction-role.mjs。启用模型问答时需有已构建的共享包和协同服务运行依赖。按 schema.sql 在协同库建表。Python 3.12 独立环境仅安装 requirements.txt，运行账号应无特权。网关使用 ZM_COMPANY_ID、ZM_ASSISTANT_MEMBER、ZM_ASSISTANT_PYTHON 和 ZM_ASSISTANT_DISPATCH。成员取自组织目录稳定编号。Python 路径必须为绝对路径。派单开关只有值 1 表示允许本人确认后发起。未显式启用多人模式且未设置单个成员时关闭入口。可选 ZM_ASSISTANT_KNOWLEDGE 为键是项目 UUID、值是文档 UUID 数组的 JSON 字符串。自动参考与手选合计限 8 份。未绑定时只读取明确选中的资料。

新版工作区内置总助。仅对使用旧版工作区的组织，可单独运行下面的命令构建兼容挂件，发布到同源静态目录并用 defer 脚本引入。两种入口只选一种。团队样例中的负责人是占位提示，不赋予任何权限。派单时以组织目录和项目真实绑定为准。

    node ui/src/features/collaboration/build-assistant-widget.mjs /tmp/zhimai-widget

## 验证

在仓库根目录使用 Node.js 24.11 或更高版本的 24.x 和独立的 Python 环境。集成测试使用 PGlite 临时数据库和本地插件，不连接正式站。请将下列路径替换为测试环境的 Python 绝对路径。

    export ZM_TEST_MEM0_PYTHON=/path/to/venv/bin/python
    "$ZM_TEST_MEM0_PYTHON" -m pip install -r deploy/zhimai-memory/requirements.txt
    npm install --prefix deploy/zhimai-iteration/integration --ignore-scripts --no-package-lock
    pnpm --dir server exec tsx --test src/jeecg/assistant*.test.mjs
    "$ZM_TEST_MEM0_PYTHON" -I -B deploy/zhimai-memory/test_worker.py -v
    node --experimental-transform-types --test deploy/zhimai-iteration/integration/assistant*.test.mjs

未配置 ZM_TEST_MEM0_PYTHON 时，需要真实 Mem0 的集成用例会跳过。生产环境只配置 ZM_ASSISTANT_PYTHON。测试用的模拟账号不会写入真实组织。

## 星鳐事件账本、MCP 与本地语义记忆（独立候选变更）

本候选基于 c3bfceb8，不覆盖尚未合并的本机星鳐对话与 Skills 工作。上线之前须合并、复测，并先在目标库应用本目录 schema.sql 的新增表；旧版服务器仍可忽略新增表。新服务器必须能访问两张新增表，否则写操作事务回滚。既有个人数据不重置。

- `zm_assistant_event` 是私有、完整的动作事件账本；快照仍只显示最近 100 条。事件记录种类、时间、私有主体、任务/记忆/执行编号与必要状态。事件不保存原始内容、完整 MCP 响应、外部密钥或凭据。记忆撤回留 ID 墓碑，即使最近事件滚出快照，旧事件也不能恢复事实。
- `zm_assistant_execution` 保存一次执行的幂等占位、技能 ID/版本、工具及经实际读回核验的回执。started/uncertain 表明需对账，绝不等于成功或自动重试；不同请求不能复用编号。`createAssistantMcpExecutor` 当前候选仅支持 `personal.save → save_personal_task`。调用方必须绑定当前认证上下文、服务器信任的技能目录及权限检查、真实 MCP client、当前用户任务读回函数。其他工具须独立增加授权、参数及回执约束，不可任意扩展字符串。当前集成测试用真实 MCP SDK 的内存传输，调用真实 createAssistant 和 PGlite，不是网络生产 MCP，也不是模型驱动选择。
- `createAutoMemory` 是后续星鳐聊天保存用户消息后的内部钩子，只对已验证用户原话中的两个明确长期偏好模板自动学习，复用现有 remember/forget 与持久事件 ID；不会学习模型、工具、引用或一次性任务内容。当前未接入正式聊天入口。后续使用公司本地提炼模型扩大覆盖，需独立隐私、成本、去重、纠正及异步恢复验收；不能把模型的陈述当业务事实。
- 可选语义检索使用本地、固定校验值的 intfloat/multilingual-e5-small 量化 ONNX、CPU 单线程，复用 Mem0/Qdrant，不发送工作内容给外部模型。未配置模型时保留原有词汇检索；配置后如果路径、依赖、校验或模型执行失败，明确返回不可用，不降级冒充语义模式。现有进程的禁网络/禁写规则保留。原授权快照仍为唯一记忆事实源。0.87 门限仅是本候选合成用例的初始值，正式使用前应按企业中文场景标注样本进行精确率/召回率校准。

### 可选语义模型安装（仅隔离环境示例）

模型主页 https://huggingface.co/intfloat/multilingual-e5-small （MIT），固定 revision `614241f622f53c4eeff9890bdc4f31cfecc418b3`。部署管理员须从可信官方来源获取原始文件，保留模型许可，离线校验：

| 本地文件名 | 官方文件 | SHA256 |
|---|---|---|
| model.onnx | onnx/model_qint8_avx512_vnni.onnx | dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88 |
| tokenizer.json | onnx/tokenizer.json | 0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39 |

约 130 MiB 模型与 tokenizer，运行内存/CPU 尚未在正式主机验证。单独的 Python 环境执行 `pip install -r requirements-semantic.txt`，模型目录只读。将 `ZM_ASSISTANT_EMBEDDING_DIR` 配置为绝对路径。需保持运行环境网络隔离、受限权限。模型不随补丁分发。

### 合并与接续

1. 合并原工作区之前先核对未推送的七个工具、动态 Skills 和星鳐独立对话界面，保持现有 HTTP API 与权限边界。
2. 将 MCP executor 接至经过身份认证的模型工具调用处理流程。首个工具只接受已审阅个人计划摘要，使用稳定服务端 runId；实际创建后经同一账号回查，任务存在且匹配才写 verified。错误和未知结果不得重放。下一步再扩展团队派单（须真实审批）及原生交付事件，不能把人工标记 done 当作外部工作完成。
3. 在保存真实用户消息之后，按已验证 user-turn UUID 调用 auto-memory 钩子；不接受客户端声明 role/owner；接回原聊天后增加持久消息来源追踪和失败事件恢复。此候选尚未完成通用语义事实提炼及自动事件队列。
4. 在隔离测试账号上验证网页和 Mac 的同一任务、跨会话记忆、实际模型工具调度及团队派单到交付。接入测试需单独批准模型费用；正式环境发布及员工范围由管理员确认。

本候选验证命令（隔离 Python 实际安装 Mem0 SDK 和量化语义模型）：

    node --test server/src/jeecg/assistant*.test.mjs
    /path/to/venv/bin/python -I -B deploy/zhimai-memory/test_worker.py -v
    ZM_TEST_MEM0_PYTHON=/path/to/venv/bin/python ZM_TEST_EMBEDDING_DIR=/absolute/model-dir node --experimental-transform-types --test deploy/zhimai-iteration/integration/assistant*.test.mjs
