# Paperclip 中文工作台

基于 [Paperclip v2026.1214.0](https://github.com/paperclipai/paperclip/releases/tag/v2026.1214.0)，基线提交为 `39ab339c76103f7731d7c6a9e81910985f3516a5`。这是社区维护的前端改动。后端、数据库、权限、预算和模型请求沿用上游实现。

## 使用

首次打开默认使用简体中文。登录页右上角和工作台左下角的账户菜单均可选择 **简体中文 / English**。切换时会提示保存草稿并刷新页面。如果有尚未写入的操作，请等保存完成后再切换。偏好仅保存在当前浏览器的 `paperclip.workbench.language` 中。

优先覆盖登录、创建组织、对话、AI 同事、任务、项目、审批和常用设置。遇到未收录的文案会保留英文。部分高级配置、长提示、动态拼接内容、服务端报错和插件仍可能显示英文。该改动不会调用翻译服务，也不会翻译用户文档、对话正文或模型回复。

## 从源码启动

需要 Node.js 24.11 或更新版本、pnpm 9.15.4 和本仓库的读取权限。请克隆下方指定的分支。直接安装官方 npm 包会加载上游界面。

```sh
git clone --single-branch --branch i18n/zh-v2026.1214.0 https://github.com/jiaweifreshair/paperclip-zh.git
cd paperclip-zh
bash Paperclip-zh.command
```

在 Mac 上也可双击项目根目录的 `Paperclip-zh.command`。初次运行会联网安装锁定依赖、检查词表、运行测试并构建前端。脚本使用 `.paperclip-local/zh-1214` 作为独立数据目录，只监听本机。检查接口和前端入口后，Mac 会打开 [127.0.0.1:3310](http://127.0.0.1:3310)。保留终端窗口，按 Control-C 停止。使用干净的源码目录，避免放入生产环境配置。此模式仅适合本机验证。

## 独立浏览器验收

项目已包含 Playwright。安装锁定依赖后，使用以下命令运行，或在已装 Google Chrome 时使用 `PAPERCLIP_PLAYWRIGHT_CHANNEL=chrome bash scripts/workbench-zh.sh smoke`。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
bash scripts/workbench-zh.sh smoke
```

[验收用例](tests/e2e/workbench-zh.spec.ts) 通过项目自带的测试服务启动临时 PostgreSQL，检查健康接口，在新组织中创建一条标题为 `Save` 的任务。浏览器从简体中文切换到英文，刷新后再切回中文，并从 API 检查标题和状态。验收结束后，测试服务随 Playwright 退出。全程无需模型密钥。

## 维护词表

- 在 [中文词表](ui/src/i18n/workbench/zh-CN.json) 添加英文原文和中文译文。英文原文也是回退值。
- 增加语言时，在同目录新建对应 JSON，并在 [语言注册表](ui/src/i18n/workbench/catalogs.ts) 中登记名称和词表。选项与构建使用同一注册表。上游已用 i18next 管理的界面继续使用原有语言文件及其校验规则。
- [构建插件](ui/workbench-i18n/plugin.mjs) 使用上游开发依赖 `oxc-parser` 解析界面源码。它只处理白名单里的静态展示文案。不要将业务值、请求参数、模型指令、路由、状态标识或用户填写的文本放进自动替换范围。少量动态状态和时间在展示函数里处理。
- 本地开发修改词表后请重启 Vite，使构建期匹配清单和浏览器资源同步。未增加运行时依赖、常驻进程或页面文本监听器。

## 每次更新后的检查

```sh
node --test ui/workbench-i18n/transform.test.mjs
node ui/workbench-i18n/audit.mjs --missing > /tmp/paperclip-ui-missing.tsv
pnpm exec vitest run ui/src/i18n/workbench.test.ts ui/src/i18n/locale-validation.test.ts
pnpm --filter @paperclipai/ui build
```

检查报告首行汇总变换前后的解析结果与命中数，此后按频次列出未收录的候选文案、示例文件及英文原文。其中包含产品名和技术标识，需要人工判断。报告只覆盖指定范围内的静态候选，不能代表全站翻译率。

冒烟测试时可把任务命名为 `Save`，把成员命名为 `Tasks`。在两种语言下分别检查名称、任务视图、批准和拒绝操作，确认刷新后所选语言仍生效。

## 跟随上游正式版

在干净工作区，从当前汉化分支新建升级分支。将下方的版本号换成已核实的下一个正式版，避免直接跟随开发分支。

```sh
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/paperclipai/paperclip.git
printf 'Official release tag (vYYYY.MMDD.N) > '
read -r tag
git fetch upstream "refs/tags/$tag:refs/tags/$tag" &&
  git switch -c "upgrade/zh-$tag" &&
  git merge --no-ff "refs/tags/$tag"
```

若出现冲突，优先保留上游的业务逻辑，在新界面入口恢复语言选择和编译插件。按新版本的要求安装依赖，重新执行上面的检查并对比候选清单。在试用环境验证后再决定是否合并。原始发布标签和已验证的中文分支保留作回退点。

本仓库沿用 [上游许可证](LICENSE)。不要将公司数据、环境配置或 API 密钥提交到公开仓库。
