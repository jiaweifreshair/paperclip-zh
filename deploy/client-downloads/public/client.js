"use strict";
const byId = (id) => document.getElementById(id);
const statusBox = byId("status"),
  login = byId("signin"),
  retry = byId("retry"),
  current = byId("current"),
  historyBox = byId("history"),
  list = byId("list");
const path = "/api/zhimai/client-releases";
let busy = false,
  loaded = false;
function el(tag, text, cls) {
  const child = document.createElement(tag);
  if (text) child.textContent = text;
  if (cls) child.className = cls;
  return child;
}
function row(r, primary) {
  if (
    !/^[a-z0-9.-]+$/i.test(r.version) ||
    !/^[a-z0-9_][a-z0-9._-]*\.(dmg|zip)$/i.test(r.filename) ||
    r.url !== path + "/" + r.version + "/" + r.filename ||
    !/^[a-f0-9]{64}$/.test(r.sha256)
  )
    throw Error();
  const article = el("article"),
    top = el("div", null, "top"),
    meta = el("div", null, "meta");
  top.append(
    el(primary ? "h2" : "h3", (primary ? "推荐版本 " : "") + "v" + r.version),
    el(
      "span",
      { internal: "内部测试版", beta: "测试版", stable: "正式版" }[r.channel],
      "badge",
    ),
  );
  const date = new Date(r.publishedAt).toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  for (const v of [
    "macOS · " +
      { arm64: "Apple 芯片", x64: "Intel", universal: "通用版" }[r.arch],
    (r.size / 1048576).toFixed(1) + " MiB",
    date,
  ])
    meta.append(el("span", v));
  article.append(top, meta, el("p", r.notes, "notes"));
  if (!r.notarized)
    article.append(
      el(
        "p",
        r.developerIdSigned
          ? "此版本未经 Apple 公证。"
          : "此版本未经 Apple 开发者签名和公证，macOS 可能阻止安装。",
      ),
    );
  const a = el(
    "a",
    "↓  下载 v" + r.version + " · " + r.filename.split(".").pop().toUpperCase(),
    "primary",
  );
  a.href = r.url;
  a.download = r.filename;
  const actions = el("div", null, "actions");
  actions.append(a);
  const check = el("details", null, "integrity");
  const copy = el("button", "复制校验值");
  copy.type = "button";
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(r.sha256);
      copy.textContent = "已复制";
    } catch {
      copy.textContent = "请选中上方校验值复制";
    }
  };
  check.append(
    el("summary", "查看 SHA-256 校验值"),
    el("code", r.sha256),
    copy,
  );
  article.append(actions, check);
  return article;
}
async function load() {
  if (busy) return;
  busy = true;
  loaded = false;
  for (const target of [login, retry, current, historyBox])
    target.hidden = true;
  statusBox.hidden = false;
  statusBox.textContent = "正在核对登录状态…";
  current.replaceChildren();
  list.replaceChildren();
  try {
    const res = await fetch(path, {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 401 || res.status === 403) {
      login.hidden = retry.hidden = false;
      statusBox.hidden = res.status === 401;
      if (res.status === 403)
        statusBox.textContent = "请切换到有下载权限的智脉组织账号。";
      retry.textContent = "重新检查登录状态";
      return;
    }
    if (!res.ok) throw Error();
    const data = await res.json();
    const item = data.releases.find((r) => r.version === data.current);
    if (item) current.append(row(item, true));
    for (const r of data.releases) if (r !== item) list.append(row(r, false));
    statusBox.hidden = !!item;
    if (!item) statusBox.textContent = "目前没有推荐版本。";
    current.hidden = !item;
    historyBox.hidden = !list.childElementCount;
    loaded = true;
  } catch {
    retry.hidden = false;
    retry.textContent = "重新加载";
    statusBox.hidden = false;
    statusBox.textContent = "暂时无法查看版本，请稍后重试。";
  } finally {
    busy = false;
  }
}
retry.onclick = load;
window.addEventListener("focus", () => {
  if (!loaded) load();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) load();
});
load();
