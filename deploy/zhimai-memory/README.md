# 智脉个人 AI 总助 · 集中式服务与成员隔离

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
- PostgreSQL 的 public.zm_personal_assistant 保存本人点击“确认记住”的简短事实与最近操作。每人可设置总助名称和步骤详略，最多保存 50 条记忆、40 条个人待办和最近 100 条交互事件，界面展示最近 12 条。事件类型包括设置、记忆、待办、预览和派单，保留操作时间、必要的去重标识及派单回执，不留需求正文、文档片段或模型输入。待办单独保存需求、步骤和验收条件，不保存引用原文。删除记忆会影响后续查询，已保存的待办、已分享的工单和数据库既有备份不会随之删除。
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

服务端需要同时保留 deploy/zhimai-memory、deploy/zhimai-iteration 的 workflow.mjs、dev-schema.mjs、team.json、routine.json 以及 deploy/validate-org-flow-pack.mjs。按 schema.sql 在协同库建表。Python 3.12 独立环境仅安装 requirements.txt，运行账号应无特权。网关使用 ZM_COMPANY_ID、ZM_ASSISTANT_MEMBER、ZM_ASSISTANT_PYTHON 和 ZM_ASSISTANT_DISPATCH。成员取自组织目录稳定编号。Python 路径必须为绝对路径。派单开关只有值 1 表示允许本人确认后发起。未显式启用多人模式且未设置单个成员时关闭入口。可选 ZM_ASSISTANT_KNOWLEDGE 为键是项目 UUID、值是文档 UUID 数组的 JSON 字符串。自动参考与手选合计限 8 份。未绑定时只读取明确选中的资料。

新版工作区内置总助。仅对使用旧版工作区的组织，可单独运行下面的命令构建兼容挂件，发布到同源静态目录并用 defer 脚本引入。两种入口只选一种。团队样例中的负责人是占位提示，不赋予任何权限。派单时以组织目录和项目真实绑定为准。

    node ui/src/features/collaboration/build-assistant-widget.mjs /tmp/zhimai-widget

## 验证

在仓库根目录使用 Node.js 24.11 或更高版本的 24.x 和独立的 Python 环境。集成测试使用 PGlite 临时数据库和本地插件，不连接正式站。请将下列路径替换为测试环境的 Python 绝对路径。

    export ZM_TEST_MEM0_PYTHON=/path/to/venv/bin/python
    "$ZM_TEST_MEM0_PYTHON" -m pip install -r deploy/zhimai-memory/requirements.txt
    npm install --prefix deploy/zhimai-iteration/integration --ignore-scripts --no-package-lock
    node --test server/src/jeecg/assistant*.test.mjs
    "$ZM_TEST_MEM0_PYTHON" -I -B deploy/zhimai-memory/test_worker.py -v
    node --experimental-transform-types --test deploy/zhimai-iteration/integration/assistant*.test.mjs

未配置 ZM_TEST_MEM0_PYTHON 时，需要真实 Mem0 的集成用例会跳过。生产环境只配置 ZM_ASSISTANT_PYTHON。测试用的模拟账号不会写入真实组织。
