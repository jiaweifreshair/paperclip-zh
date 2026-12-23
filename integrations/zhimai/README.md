# 智脉双端协作视图

本机私有云沿用原有岗位和 Bot 身份。智脉工作台和 Paperclip 工作概览按公司已发布流程中的岗位 ID 显示同事。未发布流程的组织保留原有概览。单纯查看页面不会安装岗位、执行任务、触发审批或生成示例。

## 接入条件

1. 使用 Paperclip 的 `local_trusted` 模式并只监听本机回环地址。将 `PAPERCLIP_LOCAL_KNOWLEDGE_ORIGIN` 设为同机已配对的智脉业务服务地址，格式为 `http://127.0.0.1:<port>`。
2. 智脉侧需要已有的岗位绑定、组织目录、资料授权和流程运行模块。两个文件都是这套智脉代码的增量补丁，上游空白 Nuphos 无法单独使用。请在匹配的智脉源码根目录逐步应用，检查未通过时先核对基线。已安装首个补丁且支持 `POST /internal/paperclip/flow-activity` 时直接从第二步开始。

   ```sh
   # 将 INTEGRATION 设为本 README 所在目录的绝对路径
   git apply --check "$INTEGRATION/flow-activity.patch" && git apply "$INTEGRATION/flow-activity.patch"
   git apply --check "$INTEGRATION/live-crew.patch" && git apply "$INTEGRATION/live-crew.patch"
   ```

3. 已发布的流程可直接读取。首次发布前，在服务端配置 `PAPERCLIP_BUSINESS_ROLE_NAMESPACE` 和 `PAPERCLIP_BUSINESS_SKILL_NAMESPACE`，分别对应岗位全名中“ · ”之前的组织标识，以及技能名称首个分隔符前的命名空间。公开版本不包含企业的实际配置或业务目录。缺少配置时拒绝新安装。
4. 重新构建智脉服务、桌面客户端和 Paperclip 管理端。打开相同组织的工作台与工作概览，保持页面可见。默认跟随运行，选择同事或记录可以查看细节。九个岗位各有独立 SVG，两个端使用同一套原画。已有自定义头像和未绑定的个人 Bot 继续沿用原配置。暂停动画和系统减少动态效果均不影响状态更新。

## 数据边界

- 管理端按公司读取流程定义、当前运行和活动回执。知识服务通过一次性票据向配对的管理端确认公司，再核对资料版本、岗位授权和接任绑定。活动响应不包含原文、模型输出或凭据。
- 智脉仅允许已配对的当前组织管理员调用活动接口。既要有已发布的岗位，又要有当前有效的本人私有 Bot 绑定。切换身份、失去授权或查询失败后，不继续展示上一次的岗位明细。
- 只有真实运行中的岗位显示工作动作。收到与当前会审上一步成功回执匹配的来源编号后，才显示实时接收。接收完成后，如果下游回执仍引用该来源，就计入已交接。仅有前后顺序、历史回放、等待调度或需要人工核验都不计入实时接收。会审和正式交付分别展示。
- 选择模型参与资料会审时，只从已授权的资料行提取受控业务词和行号。没有适用内容时不把原文交给模型。不要在未获授权的组织启动会审。
- 活动接口不可用时不展示未经确认的交接。保持本机服务只对配对的本地应用开放。

## 定向测试

在已安装依赖的 Paperclip 仓库运行以下检查。

```sh
pnpm --dir ui exec vitest run src/lib/zhimai-work.test.ts src/components/ZhimaiPortrait.test.tsx
pnpm --dir server exec vitest run src/__tests__/business-flow-activity.test.ts
pnpm --dir ui build
```

在已接入的智脉仓库核对授权、交接来源、脱敏和桌面展示。

```sh
(cd apps/backend && bun test src/lib/library/flow-activity.test.ts src/lib/library/flow-retry.test.ts src/lib/library/review-signals.test.ts)
(cd apps/desktop && node --experimental-strip-types --test src/organization/crew*.test.ts && bun run build)
```

双端联测时，逐项比对实际运行中的公司、岗位、步骤、运行编号和接收来源，再检查已完成回执。检查前后两个岗位交替时，任务和资料列表的位置应稳定。不要为录制演示重复执行正式业务。

### 桌面窗口防闪回归

`crew-window-probe.mjs` 仅用于独立的 Playwright Electron 测试窗口，不修改日常窗口，不保存图像。macOS 上连续裁剪截图可能临时改变合成画布尺寸。监测时隐藏测试窗口，先取完整画面，需要裁剪时在内存中处理。检查返回的尺寸、平均亮度范围和透明度，结合页面实际变化判断。亮度会随主题和真实内容变化。

```js
const win = await electronApp.browserWindow(testPage)
await win.evaluate(w => {
  w.webContents.setBackgroundThrottling(false)
  w.hide()
})
const probe = await observeCrewWindow(win)
try {
  for (let i = 0; i < 20; i++) await probe.sample()
} finally {
  const results = await probe.stop()
  assert.ok(results.frames > 0)
  assert.equal(results.sizes.length, 1)
}
```
