// Optional companion script for older organization builds. The current UI opens
// Assistant from Workspace, so builds with the new navigation omit this script.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { X } from "lucide-react";
import { initializeLanguage, uiText as t } from "@/i18n/workbench";
import { Assistant, assistantAccess } from "./Assistant";
import css from "./style.css?inline";
import widget from "./assistant-widget.css?inline";

const prefix = /^[A-Za-z0-9_-]{1,64}$/;
export function taskRoute(candidate) {
  const url = new URL(candidate.href);
  const params = url.searchParams;
  if (url.protocol !== "https:" || url.origin !== location.origin || url.username || url.password || url.hash)
    return false;
  if (url.pathname === "/nuphos.html") return !url.search;
  const parts = url.pathname.split("/");
  return parts.length === 3 && prefix.test(parts[1]) && parts[2] === "business-flows" &&
    params.get("tab") === "collaboration" &&
    [...params.keys()].every((key) => params.getAll(key).length === 1 &&
      ["tab", "taskLocale", "view"].includes(key)) &&
    [null, "groups"].includes(params.get("view")) &&
    [null, "zh-CN", "en"].includes(params.get("taskLocale"));
}

function Launcher({ request, accountKey, onExpired }) {
  const [open, show] = useState(false);
  const button = useRef(null);
  const panel = useRef(null);
  useEffect(() => {
    if (open) panel.current.showModal();
  }, [open]);
  return (
    <>
      <style>{css.replaceAll(":root", ":host") + widget}</style>
      <button className="assistant-trigger" ref={button} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => show(true)}><img src="/favicon.svg?v=xingyao2" width="20" height="20" alt="" draggable={false} />{t("星鳐")}</button>
      {open && (
        <dialog ref={panel} className="assistant-dialog" aria-label={t("星鳐")}
          onClose={() => { show(false); button.current?.focus(); }}>
          <div className="row spread">
            <h2>{t("星鳐")}</h2>
            <button aria-label={t("关闭")} onClick={() => panel.current.close()}><X /></button>
          </div>
          <Assistant {...{ request, accountKey, onExpired }} onUnavailable={onExpired} />
        </dialog>
      )}
    </>
  );
}

const id = "zhimai-assistant-widget-v1";
const same = (a, b) => a.companyId === b.companyId && a.person === b.person && a.admin === b.admin &&
  a.prefix === b.prefix && a.tenant === b.tenant;

export function installAssistantWidget() {
  let current;
  function clear() {
    current?.abort.abort();
    current?.root?.unmount();
    current?.host?.remove();
    current = undefined;
  }
  async function mount() {
    if (current || document.visibilityState === "hidden" || !taskRoute(location) || document.getElementById(id)) return;
    const instance = { href: location.href, abort: new AbortController() };
    const web = location.pathname === "/nuphos.html";
    const endpoint = web ? "/nuphos-api/" : "/api/";
    current = instance;
    const active = () => current === instance && location.href === instance.href;
    const expire = () => { if (current === instance) clear(); };
    async function post(op, body) {
      if (!active()) throw Error();
      const response = await fetch(endpoint + op, {
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.any([instance.abort.signal, AbortSignal.timeout(30000)]),
      });
      if (!active()) throw Error();
      if (response.status === 401 || response.status === 403) expire();
      const data = await response.json();
      if (!active()) throw Error();
      if (!response.ok) throw Object.assign(new Error(data.error || t("请重新加载")), { status: response.status });
      return data;
    }
    async function profile() {
      const actor = await post("organization-profile", {});
      if (typeof actor?.prefix !== "string" || !prefix.test(actor.prefix) ||
          !Number.isSafeInteger(actor.tenant) || actor.tenant < 0 ||
          typeof actor.companyId !== "string" || !actor.companyId.trim() ||
          typeof actor.person !== "string" || !actor.person.trim() ||
          typeof actor.admin !== "boolean" ||
          (!web && location.pathname !== "/" + actor.prefix + "/business-flows") ||
          ((web || new URL(location.href).searchParams.has("taskLocale")) && actor.admin))
        throw Error();
      return actor;
    }
    try {
      const identity = await profile();
      const scope = { view: identity.admin ? "admin" : "client", companyId: identity.companyId };
      const probe = () => assistantAccess((data) => post("assistant", { ...data, ...scope }));
      const access = await probe();
      if (!access.enabled || !active()) return expire();
      instance.validate = async (recheck = false) => {
        try {
          if (recheck) {
            const currentAccess = await probe();
            if (!currentAccess.enabled || currentAccess.accountKey !== access.accountKey) throw Error();
          }
          if (same(identity, await profile()) && active()) return;
        } catch { /* A changed or unverified session must not retain private material. */ }
        expire();
        throw Error();
      };
      await instance.validate();
      if (!active() || document.getElementById(id)) return expire();
      async function request(data) {
        await instance.validate();
        const result = await post("assistant", { ...data, ...scope });
        if (result.enabled === false || (data.action === "home" && result.accountKey !== access.accountKey)) {
          expire();
          throw Error();
        }
        return result;
      }
      initializeLanguage();
      const host = document.createElement("div");
      host.id = id;
      document.body.append(host);
      instance.host = host;
      instance.root = createRoot(host.attachShadow({ mode: "open" }));
      instance.root.render(<Launcher request={request} accountKey={access.accountKey} onExpired={expire} />);
    } catch {
      expire(); // A missing extension must leave the previous task page unchanged.
    }
  }
  let href;
  function navigate() {
    if (!window.document || href === location.href) return;
    href = location.href;
    clear();
    void mount();
  }
  function resume() {
    if (document.visibilityState === "hidden") return clear();
    if (!current?.host) return void mount();
    // A cookie can change in another window while the task page stays visible.
    // Hide the existing dialog until the most recent check has succeeded.
    const instance = current;
    instance.host.hidden = true;
    const check = instance.validate(true);
    instance.pending = check;
    void check.then(() => {
      if (current === instance && instance.pending === check) instance.host.hidden = false;
    }).catch(() => {});
  }
  function leave(event) {
    if (event.persisted) clear();
    else uninstall();
  }
  const observer = !window.navigation && new MutationObserver(navigate);
  if (observer) observer.observe(document.body, { childList: true, subtree: true });
  window.navigation?.addEventListener("currententrychange", navigate);
  window.addEventListener("popstate", navigate);
  window.addEventListener("hashchange", navigate);
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  navigate();
  function uninstall() {
    if (observer) observer.disconnect();
    window.navigation?.removeEventListener("currententrychange", navigate);
    window.removeEventListener("popstate", navigate);
    window.removeEventListener("hashchange", navigate);
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", resume);
    clear();
  }
  return uninstall;
}
