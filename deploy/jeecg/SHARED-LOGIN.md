# 三个应用共用 JeecgBoot 账号的接入与验收

Paperclip、Ontology Studio、Nuphos 网页和公司版桌面端各自显示登录表单。用户在要使用的应用中输入组织账号、密码和四位图形验证码。应用后台把表单提交给 JeecgBoot 校验，在核对当前租户、成员状态和应用权限后建立自己的会话。登录过程中无需打开组织门户。人员、部门和角色仍在 JeecgBoot 维护。

## 登录入口

下表中的域名以 `example.org` 为例，实际域名由 `render.py --zone` 生成。

| 入口 | 登录位置 | 登录后的页面和权限 |
| --- | --- | --- |
| JeecgBoot | `https://login.example.org/` | 原生登录和租户选择。首页为「人员与组织」，管理员可使用已授权的成员、部门和角色管理页，普通成员只见个人组织信息 |
| Paperclip | `https://org.example.org/` | 具有当前租户 `zhimai_collab_admin_<租户号>` 角色的管理员进入 `/<prefix>/dashboard` 工作总览 |
| Ontology Studio | `https://ontology.example.org/` | 进入获授权的本体工作区。空库由首位 `zhimai_studio_admin_<租户号>` 管理员首次进入时初始化，其他成员按工作区访问策略授权 |
| Nuphos 网页 | `https://org.example.org/nuphos.html` | 在当前页进入「我的任务」，只办理分配给本人的任务 |
| Nuphos 公司版桌面端 | 原客户端启动页 | 登录后进入完整工作台。首次使用「我的协同任务」时，在门户确认本人设备 |

同一个人只维护一份 JeecgBoot 账号和组织成员关系。智脉的统一管理员在同一租户内持有原生账号管理员权限包、协同管理员角色和本体管理员角色。三个授权可分别撤回，不使用平台超级管理员。管理员登录 Nuphos 也仅有本人任务权限。案件审批、岗位执行权和后台任务授权仍由各业务系统处理。

## 租户内管理权限

在 JeecgBoot 的目标租户中，给同一名指定管理员分配 `accountAdmin` 权限包和两个应用角色。权限包关闭自动分配。管理页面读取当前账号的有效组织列表，只使用与当前租户 ID 匹配的组织名称。列表返回前若已切换租户，放弃这次结果。原生签名校验保持开启。

| 管理项 | 租户菜单 | 授权范围 |
| --- | --- | --- |
| 我的租户 | `/mytenant` | 上级菜单 |
| 成员 | `/system/tenant/TenantUserList` | 新增成员、邀请、移出当前租户 |
| 部门 | `/depart/TenantDepartList` | 添加、编辑、删除和批量删除组织内部门 |
| 角色 | `/system/role/TenantRoleList` | 添加、编辑、删除租户角色，为角色分配成员，移除单个或多个角色成员 |

按菜单所属租户功能选择操作权限。不要把全局删除用户、跨租户管理、管理权限包的权限随成员管理分配。离职时停用成员关系，调整职责时分别更新权限包和两个应用角色。设备登录不继承这些管理操作。

## 应用登录和退出

网页向当前站点发送同源 JSON 请求。公司版桌面由主进程访问独立的 Nuphos 后端，组织登录会话仅保留在内存中。工作台内的协同任务使用单独的设备授权。

| 应用 | 验证码和登录的路径前缀 | 退出请求 |
| --- | --- | --- |
| Paperclip | `/organization/` | `/api/logout` |
| Ontology Studio | `/organization/`，使用 Studio 站点 | `/api/access/signout` |
| Nuphos 网页 | `/organization/tasks/` | `/nuphos-api/logout` |
| Nuphos 桌面端 | `/auth/jeecg/` | `DELETE /auth/sessions/current` |

在路径前缀后附加 `captcha` 获取验证码。网页使用 POST 并提交空对象，桌面使用 GET。随后向同一前缀的 `login` 提交 `username`、`password`、`captcha`、`checkKey`。验证码有效期为 60 秒。提交失败后使用新图重试。客户端不能指定租户、角色或身份服务地址。

协同管理端和 Nuphos 网页在获取验证码时开始倒计时，预留 3 秒给网络传输。页面隐藏或两分钟没有操作时暂停自动换图，返回或继续输入时检查有效期。验证码校验失败时只清空验证码并聚焦到新图的输入框。密码仅保留在当前表单中，不写入浏览器存储。其他登录失败会清空密码。换图不会自动重新提交登录请求。

网页应用后台通过固定的 `JEECG_URL` 调用 `/sys/randomImage/{checkKey}` 和 `/sys/login`。当前登录租户须与服务端 `ZM_TENANT` 一致。如果多租户用户遇到组织不匹配，请先在 JeecgBoot 选择正确的组织，再回应用登录。后台使用 `/zhimai/directory` 或 `/zhimai/directory/studio` 复核成员和应用权限。业务服务不保存密码。直接登录时 JeecgBoot 令牌由应用后台持有，浏览器只接收应用自身的 HttpOnly 会话。

各应用直接登录时分别取得独立的 JeecgBoot 令牌。Paperclip 和 Nuphos 网页共用协同站点，分别使用 `__Host-zm_org` 和 `__Host-zm_tasks`，任务页通过 `/nuphos-api/` 办理业务。在应用中退出会清除该会话，并请求 JeecgBoot 注销本次登录的令牌。其他独立登录的应用和设备保持登录。成员被停用、退出租户或切换组织后，各服务在受保护请求中重新校验。

## 旧入口和门户兼容

- `organization.conf` 在门户站点保留旧书签。`/paperclip.html` 和 `/studio.html` 分别通过 HTTP 302 转到对应应用首页，`/nuphos.html` 转到协同站点的 `/nuphos.html`。这些精确匹配规则优先于门户静态页。升级旧站时需同步更新代理规则。
- 从 JeecgBoot 顶栏进入协同或本体仍可使用原有 `/organization/session` 交换门户会话。退出门户会使通过该令牌建立的会话在下次校验时失效。从这个入口进入 Paperclip 后退出协同也会注销所用门户令牌。通过门户进入 Studio 后退出工作台只清除 Studio 会话。
- 普通版 Nuphos 不设置 `ZHIMAI_JEECG_API`，保留个人登录。公司版通过「我的协同任务」发起配对，在门户顶栏「连接 Velaris」确认本机显示的连接码。断开配对后返回工作台，退出工作台需单独操作。普通工单由网页版核验本人权限。旧版设备接口保留用于兼容性测试。

## 构建副本

从 Paperclip 根目录执行，三个业务仓库与 JeecgBoot-ai-global 并列。构建放在有足够资源的独立构建机。只在未加入 Git 的临时目录安装接入文件。

```sh
build="$(mktemp -d)"
git -C ../JeecgBoot-ai-global archive HEAD | tar -xf - -C "$build"
mkdir "$build/paperclip-zh"
git archive HEAD | tar -xf - -C "$build/paperclip-zh"
python3 deploy/jeecg/integrate.py --minimal \
  --board "$build/paperclip-zh" --nuphos-backend ../Nuphos/apps/backend \
  --backend "$build/jeecg-boot" --frontend "$build/jeecgboot-vue3"
git -C ../JeecgBoot-ai-global status --porcelain
```

`--minimal` 会在副本中添加只读目录控制器和门户顶栏，开启系统租户控制，将首页设为人员与组织，保留旧版静态入口文件，使用原生租户成员列表并移除示例账号预填。原生登录控制器、密码逻辑、验证码和 Sa-Token 代码保持原样。脚本遇到 Git 工作树会拒绝执行。旧版默认脚本含演示界面定制，新部署要显式使用 `--minimal`。

## 发布准备

1. 为新实例固定一个公司 UUID v4，首次生成后妥善保留。先在受限网络初始化专用 JeecgBoot 数据库及 Redis。按当前分支要求完成数据库初始化、创建管理员、清理示例用户、替换所有默认凭据与配置密钥。保持验证码开启，关闭调试日志。核对 Sa-Token 的 `is-concurrent: true` 和 `is-share: false`，保证同一账号的不同登录可并存并独立退出。用原生管理界面创建租户并记录整数 ID。不要把管理员密码配置到业务服务中。禁止在代理和应用日志中记录登录正文、验证码、Cookie 或令牌。
2. 运行 `python3 deploy/jeecg/render.py --zone "$ZONE" --company "$COMPANY" --tenant "$TENANT" --out "$NEW_DIR"`。输出目录须为新目录。省略租户号时仅可预览配置。核对三个站点的 TLS 证书路径和服务端口。所有后端监听回环地址。多实例部署前需要单独解决会话共享。
3. 将 `portal.env` 中的变量用于 JeecgBoot Vue3 生产构建。安装锁定依赖并执行 `pnpm build`。门户静态产物置于 `/srv/zhimai/portal/dist`。后端在副本的 `jeecg-boot` 下执行 `mvn -pl jeecg-module-system/jeecg-system-start -am package`，运行单体启动包。注入 `jeecg.env` 和该实例专用的生产配置。核对原生登录、验证码、租户选择和角色分配，再启用业务入口。
4. Paperclip 和 Studio 各使用单独的 PostgreSQL 数据库及最小权限账户，分别从受控环境注入自己的 `DATABASE_URL`。二者必须使用相同的 `JEECG_URL`、`ZM_TENANT`、`ZM_COMPANY_ID`。修改这些字段前需要先迁移既有身份绑定。不要在新部署启用演示配置或导入演示账号。
5. 在导出的 Paperclip 副本确认 `server/src/jeecg/` 包含 `board-entry.html`、`sign-in.mjs`、`jeecg-password.mjs` 和 `nuphos-service.mjs`。Nuphos 组织任务服务随协同网关运行，设备连接依赖此模块限定本人权限。Paperclip 使用 Node 24 和仓库锁定的 pnpm，在根目录安装依赖后执行下列命令。先在内部网络启动组织版，在插件就绪后从第二个终端初始化空库。核对公司名称和大写前缀。脚本拒绝覆盖已有或不匹配的公司。

```sh
pnpm install --frozen-lockfile
pnpm --dir packages/plugins/plugin-zhimai-org build
pnpm --dir ui build:organization
pnpm --dir packages/db migrate
pnpm --dir server start:jeecg
```

```sh
# 两个终端都需要 paperclip.env 和专用数据库连接
ZM_COMPANY_NAME="$ORG_NAME" ZM_COMPANY_PREFIX="$ISSUE_PREFIX" \
  node deploy/jeecg/bind-company.mjs --initialize-empty
node deploy/jeecg/bind-company.mjs
```

6. 在 Ontology Studio 根目录确认 `src/jeecg-password.mjs` 与协同服务版本一致。使用 Node 24 安装锁定依赖，执行 `pnpm check` 和 `pnpm build`，注入 `ontology.env` 和专用数据库连接后运行 `node src/server.ts`。首次启动仅执行数据库迁移。第一位有效本体管理员进入后才会创建工作区。已有其他身份源或未绑定的工作区会阻止启动。
7. 按 Nuphos 仓库的 `deploy/zhimai/README.md` 部署独立后端，配置 `ZHIMAI_JEECG_ISSUER` 和 `ZHIMAI_JEECG_TENANT`。公司版桌面启动时的 `ZHIMAI_JEECG_API` 与 `NUPHOS_API_URL` 须指向同一受支持的 Nuphos 地址。云端构建固定使用 `https://nuphos-api.humguard.com`。桌面登录后保留原工作台和侧栏。协同任务通过现有协同网关配对，配对仅授予本人任务权限。
8. 对照实际证书路径核对 `organization.conf`。先备份已有站点，在独立的 Nginx 配置文件中加载，执行 `nginx -t`，校验成功再平滑重载。通过仅限验收人员的解析和已签发的可信证书验证。保留旧 DNS 记录和回退窗口，通过验收后再切换三个子域名。不修改主域名和其他服务。

## 更新已上线的站点

先备份当前版本及入口配置。在新目录构建门户，保留回退窗口内上一版使用的带内容指纹的静态文件，避免已打开的页面在切换语言或进入管理页时找不到资源。只补充缺失的静态文件，首页、应用入口和运行配置始终使用本次版本。

逐项确认服务已就绪。进程启动后，等待协同插件加载完成，核对组织接口、各应用的验证码请求和旧设备连接申请与取消。同步更新协同前端、Studio 前端、门户静态目录和三条旧书签规则。通过 HTTPS 复查新窗口和之前已打开的窗口。若检查失败，恢复原版本及入口配置，保留业务数据库。

## 自动复测

在隔离环境用 Java 17、Node 24 和 Python 3 运行。先安装各项目依赖。设置 `JEECG_TEST_CLASSPATH` 为当前 JeecgBoot 编译的 system-biz 与 base-core 类目录、运行依赖、Spring Test 和 H2 的绝对路径列表。测试通过 H2 及 PGlite 操作临时数据，使用模拟的 HTTP 请求、Redis、人员查询、桌面窗口和目录传输。脚本不访问生产服务，临时目录只保存测试目录投影，退出时删除。

```sh
export PGLITE_TEST_ROOT="$(mktemp -d)"
npm install --prefix "$PGLITE_TEST_ROOT" --ignore-scripts @electric-sql/pglite@0.4.3
bash deploy/jeecg/tests/run-contracts.sh
```

脚本使用模拟请求检查应用登录表单、验证码重试、租户匹配、协同与任务会话隔离及公司版桌面入口，同时构建 Studio 前端。独立 Java 进程调用原生登录和退出控制器，以合成账号和临时 Sa-Token 验证门户交换、旧设备配对、账号停用、切换租户、断开与重新登录。令牌仅在内存和测试进程管道中传递。完整的 Spring Boot、浏览器与 Electron 联调仍需按下表验收。

## 真实站点验收

| 操作 | 预期 |
| --- | --- |
| 用独立测试账号从三个应用分别登录，尝试错误或过期验证码、错误密码，再正确登录 | 未登录时显示本应用表单。失败后可刷新验证码，成功后进入本应用，无需经过门户。地址栏和登录响应中没有 JeecgBoot 令牌 |
| 访问门户首页及三个旧书签 | 首页保留 JeecgBoot 原生登录和人员管理。三个书签分别到达 Paperclip、Studio、Nuphos 网页 |
| 在同一浏览器分别直接登录协同和 Nuphos 网页，然后退出其中一个 | 协同管理员进入工作总览，任务页仅显示本人任务。退出后一端要求重新登录，另一端仍可使用 |
| 协同与本体管理员分别登录，再给普通成员授予本体只读权限 | 两种管理员角色独立生效。普通成员不能进入协同管理台，只能查看获授权的工作区 |
| 公司版桌面端已有个人账号时启动，分别以员工和管理员身份登录、配对及断开，再测试组织地址不匹配 | 不恢复个人账号。登录后显示完整工作台，两种身份配对后均只见本人协同任务，断开后返回工作台。组织地址不匹配时阻止登录 |
| 从门户顶栏进入协同与本体，以公司版客户端确认一次连接码，再退出门户 | 重复领取、取消和过期连接均失败。共享该门户令牌的会话在下次校验时失效，独立登录的会话保持有效 |
| 禁用账号、收回权限或切换租户后再访问 | 旧会话无法继续使用已撤销的权限。组织不匹配时不能登录 |
| 关闭测试账号，复查现有业务、资源和日志 | 原业务正常运行。日志没有密码、验证码内容或令牌 |

若任一关键步骤失败，保持原解析，停止新服务，恢复原代理配置并重新验证。保留独立数据卷和现有应用。
