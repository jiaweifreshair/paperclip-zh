"use strict";
(() => {
  const addLink = () => {
    const form = document.querySelector("body[data-app] main form");
    const sidebar = document.querySelector("aside.zhimai-sidebar");
    const target = form?.parentElement || sidebar;
    if (!target || target.querySelector("a[data-zm-downloads]")) return;
    const link = document.createElement("a");
    link.href = "/client-downloads";
    link.target = "_blank";
    link.rel = "noopener";
    link.dataset.zmDownloads = "1";
    link.textContent = "↓　下载智脉客户端";
    link.style.cssText = form
      ? "display:block;text-align:center;color:var(--accent);font-size:14px;margin-top:18px"
      : "display:block;margin:6px 12px 10px;padding:7px 10px;flex:none;font-size:13px;border:1px solid currentColor;border-radius:8px;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
    target.append(link);
  };
  addLink();
  if (document.querySelector("#root")) {
    let next = false;
    new MutationObserver(() => {
      if (next) return;
      next = true;
      requestAnimationFrame(() => {
        next = false;
        addLink();
      });
    }).observe(document.querySelector("#root"), {
      subtree: true,
      childList: true,
    });
  }
})();
