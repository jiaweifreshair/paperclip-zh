# 智脉客户端下载中心

下载入口为 [智脉协同](https://org.humguard.com/client-downloads)。登录页面与协同侧栏加载同源入口。员工使用「我的任务」会话，管理员使用协同管理会话。登录完成后回到原标签页即可检查新版。安装包由使用者手动下载安装，客户端不会自动替换应用。

## 发布管理

发布目录位于网页静态目录外。服务器管理员在已核准的发布环境运行下列命令。首版为 macOS 13 及以上、Apple 芯片、内部测试渠道。安装文件名必须符合 Zhimai-版本号-macos-arm64.zip。打包后完整解压，检查应用标识、最低系统、签名、敏感文件和 SHA-256，使用已审核的制品摘要。未经公证的内测版可能被系统拦截，应由发布方处理签名，保留系统安全设置。

以下为使用示例，版本、路径、发布说明和核准摘要由操作者提供。新版本发布成功后成为推荐版本。相同版本不可覆盖。

```sh
manager=/opt/zhimai-downloads/deploy/client-downloads/manage.py
python3 "$manager" list
python3 "$manager" publish "$VERSION" "$ZIP" --sha256 "$APPROVED_SHA256" --notes "$NOTES" --channel internal
python3 "$manager" current "$PREVIOUS"
python3 "$manager" withdraw "$VERSION"
python3 "$manager" restore "$VERSION"
```

- 切换推荐版本只改变下载页，已安装的应用不会自动降级。撤回前先选择其他推荐版本。恢复后需单独指定推荐版本。
- 当前按一版一个 macOS 制品管理。每次发布都锁定索引、比对摘要、保留历史文件并原子切换目录索引。仅向同组织有效会话提供已发布文件，下载地址与版本、文件名绑定。撤回后新请求失效，已完成下载的本地副本不受影响。
- 正式渠道仅供已单独验证 Developer ID 签名与公证的制品。命令行的签名、公证参数用于记录核验结果，不能执行签名或公证。
- 下载进程只监听本机。它逐次向本机协同的组织资料接口核对会话、租户、组织和工作区，不保存口令。执行账号和下载账号应分离。不要把密钥、临时传输目录、用户数据或发布索引复制进网站静态目录。
- 使用 systemd 管理 zhimai-downloads.service。更新版本索引不需要重启它。部署脚本 deploy-first.sh 仅适用已核准的初次发布环境。保留服务端原 Nginx 配置快照，后续合并网关配置应单独校验同域登录与下载入口。

## 验收

从仓库根目录运行下列离线测试，包含权限隔离、损坏文件、切换推荐版本、撤回、恢复与并发断点下载。

```sh
node --test deploy/client-downloads/server.test.mjs server/src/jeecg/client-releases.test.mjs
```

线上检查未登录时页面可打开，版本清单与指定文件都应拒绝访问。用允许的组织会话分别核对版本与完整下载摘要，再检查会话失效后的新请求。
