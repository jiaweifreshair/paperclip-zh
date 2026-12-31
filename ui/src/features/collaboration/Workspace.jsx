import { Operations, operationsNav } from "./Operations";
import { uiText } from "@/i18n/workbench";
import { Center, tabs, historyTab, pendingCount } from "./agency/Center";
import { AgencyEdit } from "./agency/Edit";
import { useState, useEffect, useRef } from "react";

import { RefreshCw, X, CheckCircle2 } from "lucide-react";
import { Assistant, assistantAccess } from "./Assistant";
import { People } from "./People";
import { adminNav, Resources } from "./Resources";
import { Tasks, NewTask, pending } from "./Tasks";

function XingyaoIcon() {
  return <img src="/favicon.svg?v=xingyao2" width="18" height="18" alt="" draggable={false} />;
}

function taskSite() {
  return import.meta.env.MODE === "organization" && location.pathname === "/nuphos.html";
}

async function request(op, data = {}, view = "client", rehearsal = false) {
  const path = rehearsal ? "http://127.0.0.1:46377/haohu/api/" : taskSite() ? "/nuphos-api/" : "/api/";
  const res = await fetch(path + op, {
    method: "POST",
    credentials: rehearsal ? "include" : "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ view, ...data }),
    ...(["assistant", "organization-profile"].includes(op) &&
      { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) }),
  });
  if (op === "assistant" && ["home", "availability"].includes(data.action) && res.status === 404)
    return { enabled: false };
  if (op === "assistant" && (res.status === 401 || res.status === 403))
    throw Object.assign(new Error(), { status: res.status });
  const j = await res.json();
  if (!res.ok)
    throw Object.assign(new Error(j.error || "请重新加载"), {
      status: res.status,
    });
  return j;
}
export function Workspace({
  rehearsal = false,
  inlineEmployee = false,
  embedded = false,
  employeeNav,
  Editor,
  onChanged,
  taskId,
  companyId,
  groupView,
  assistantRequested = false,
  edit,
  start,
}) {
  const admin = !!Editor;
  const employee = inlineEmployee && !admin;
  const organizationUrl = rehearsal ? "http://127.0.0.1:46376/" : "/organization";
  const selections = useRef({});
  const content = useRef(null);
  const call = (op, data) =>
    request(op, { ...data, companyId }, admin ? "admin" : "client", rehearsal);
  const navs = admin ? adminNav : employeeNav;
  const [s, show] = useState(null),
    [nav, go] = useState(
      taskId
        ? "tasks"
        : groupView || start || edit
          ? "groups"
          : rehearsal
            ? "center"
            : navs[0][0],
    ),
    [modal, open] = useState(null),
    [msg, toast] = useState(null);
  const [busy, setBusy] = useState(false),
    [selected, choose] = useState(taskId || null);
  const [merchantFilter, setMerchantFilter] = useState("");
  const sections = s?.agency
    ? [
        ...tabs,
        ...navs.filter(([key]) => ["people", "groups", "units"].includes(key)),
        historyTab,
      ]
    : admin && s?.merchants ? [...navs, ...operationsNav] : navs;
  const assistantScope = import.meta.env.MODE === "organization" && s?.me?.id &&
    (admin || employee) && !rehearsal && !s.rehearsal && !s.practice
    ? JSON.stringify([companyId, s.me.id, admin, taskSite()]) : null;
  const [access, allow] = useState(null);
  const [assistantChecked, setAssistantChecked] = useState(false);
  const checkId = useRef(0);
  const assistantAvailable = assistantScope && access?.scope === assistantScope;
  const openedAssistant = useRef(false);
  useEffect(() => {
    if (assistantRequested && assistantAvailable && !access.checking && !openedAssistant.current) {
      openedAssistant.current = true;
      go("assistant");
    }
  }, [assistantRequested, assistantAvailable, access?.checking]);
  const menu = assistantAvailable ? [...sections, ["assistant", "星鳐", XingyaoIcon]] : sections;
  const hideAssistant = () => {
    checkId.current++;
    setAssistantChecked(true);
    allow(null);
    go((key) => key === "assistant" ? sections[0][0] : key);
  };
  useEffect(() => {
    if (!assistantScope) {
      hideAssistant();
      return;
    }
    const clear = () => {
      checkId.current++;
      allow(null);
    };
    const verify = async () => {
      if (document.visibilityState === "hidden") return clear();
      const attempt = ++checkId.current;
      allow((previous) => previous && { ...previous, checking: true });
      try {
        const result = await assistantAccess((data) => call("assistant", data));
        if (attempt !== checkId.current) return;
        if (!result.enabled) return hideAssistant();
        // A different tab can change the cookie while this board still shows the old member.
        const actor = await call("organization-profile");
        if (attempt !== checkId.current) return;
        if (actor.companyId !== companyId || actor.person !== s.me.id || actor.admin !== admin)
          return hideAssistant();
        allow({ scope: assistantScope, accountKey: result.accountKey });
        setAssistantChecked(true);
      } catch {
        if (attempt === checkId.current) hideAssistant();
      }
    };
    void verify();
    window.addEventListener("focus", verify);
    window.addEventListener("pageshow", verify);
    window.addEventListener("pagehide", clear);
    document.addEventListener("visibilitychange", verify);
    return () => {
      checkId.current++;
      window.removeEventListener("focus", verify);
      window.removeEventListener("pageshow", verify);
      window.removeEventListener("pagehide", clear);
      document.removeEventListener("visibilitychange", verify);
    };
  }, [assistantScope]);
  const [error, setError] = useState("");
  const generation = useRef(0),
    timer = useRef();
  const notify = (text, error = false) => {
    clearTimeout(timer.current);
    toast({ text: uiText(text), error });
    timer.current = setTimeout(() => toast(null), 3600);
  };
  const reset = () => {
    generation.current++;
    show(null);
    open(null);
    if (!rehearsal) location.replace(taskSite() ? "/nuphos.html" : "/");
  };
  const fail = (e) => {
    if (
      e.status === 401 ||
      (e.status === 403 && admin && e.message.includes("协同管理员"))
    )
      reset();
    setError(uiText(e.message));
    notify(e.message, true);
  };
  const refresh = async () => {
    const version = ++generation.current;
    const data = await call("state");
    if (generation.current === version) {
      setError("");
      show(data);
    }
  };
  useEffect(() => {
    refresh().catch(fail);
  }, []);
  useEffect(() => {
    if (!s || busy || modal) return;
    const revalidate = () => {
      if (document.visibilityState === "visible") refresh().catch(fail);
    };
    const id = setInterval(revalidate, 10000);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [!!s, busy, !!modal]);
  const initial = useRef(false);
  useEffect(() => {
    if (!s || !admin || initial.current) return;
    initial.current = true;
    if (taskId && !s.tasks.some((t) => t.id === taskId))
      notify("未找到该任务，请检查组织与权限", true);
    if (!start && !edit) return;
    if (edit === "new") {
      open({});
      return;
    }
    const r = s.resources.find((n) => n.scene === (edit || start));
    if (!r?.version) {
      notify("未找到该神经节", true);
      return;
    }
    if (start && !r.canStart) {
      notify("请由已授权的负责人派单", true);
      return;
    }
    open({ r, start: !!start });
  }, [s, admin, edit, start, taskId]);
  const perform = async (action) => {
    if (busy) return false;
    setBusy(true);
    try {
      await action();
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const act = (op, data) =>
    perform(async () => {
      const result = await call(op, data);
      open(null);
      if (op === "dispatch") {
        choose(result.id);
        go("center");
      } else if (op === "agency-action") {
        if (nav === "inbox") choose(null);
      } else if (result.id && op !== "merchant") {
        choose(result.id);
        go("tasks");
      }
      await refresh();
      if (!["dispatch", "agency-action", "merchant"].includes(op))
        onChanged?.();
      notify(
        {
          merchant: "店铺已保存",
          "link-merchant": "商家归属已更新",
          dispatch: "已创建 " + result.ids?.length + " 张独立任务",
          "agency-action": "操作已记录",
          configure: "协同配置已保存",
          recheck: "已提交复验，原工单保持不变",
          create: "任务已创建",
          return: "已退回负责人",
          review: "已提交决策人",
          run: "已重新提交",
          accept: s?.rehearsal || s?.practice
            ? "演练已验收，正式签收仍由所有者办理"
            : "已验收，成果已归档",
          comment: "说明已添加",
          handover: "待办已移交",
        }[op],
      );
    });

  const navigation = s && (
    <nav className={employee ? "employee-menu" : "row wrap"} aria-label={uiText("人机协同")}>
      {menu.map(([key, title, Icon]) => (
        <button
          key={key}
          aria-current={nav === key ? "page" : undefined}
          title={uiText(title)}
          className={nav === key ? "active" : ""}
          onClick={() => {
            if (employee) {
              selections.current[nav] = selected;
              content.current.scrollTop = 0;
            }
            setMerchantFilter("");
            go(key);
            choose(employee ? selections.current[key] ?? null : null);
          }}
        >
          <Icon />
          <span>{uiText(title)}</span>
          {key === "inbox" && pendingCount(s.agency.tasks) > 0 && (
            <i>{pendingCount(s.agency.tasks)}</i>
          )}
          {key === "todo" && s.tasks.some(pending) && (
            <i>{s.tasks.filter(pending).length}</i>
          )}
        </button>
      ))}
    </nav>
  );

  return (
    <>
      {msg && (
        <div role="status" className={"toast " + (msg.error ? "error" : "")}>
          <CheckCircle2 />
          {msg.text}
        </div>
      )}
      {!s ? (
        <div className="empty">
          {error ? (
            <>
              <span role="alert">{error}</span>
              {rehearsal && !embedded && (
                <a className="dark" href={organizationUrl}>
                  前往组织登录
                </a>
              )}
              <button onClick={() => refresh().catch(fail)}>重试</button>
            </>
          ) : (
            "正在读取协同任务…"
          )}
        </div>
      ) : (
        <div className={employee ? "board employee-workspace" : "board"}>
          {employee && (
            <aside className="employee-sidebar">
              <div className="employee-brand">
                <img width="30" height="30" src="/favicon.svg?v=xingyao2" alt="" draggable="false" />
                <strong>{taskSite() ? "Nuphos" : uiText("智脉")}</strong>
                <small>{uiText("智能协同")}</small>
              </div>
              <div className="employee-organization" title={s.organization}>{s.organization}</div>
              {navigation}
              <div className="employee-person" title={s.me.name}>
                <span className="employee-initial" aria-hidden="true">{Array.from(s.me.name)[0]}</span>
                <span>{s.me.name}</span>
              </div>
            </aside>
          )}
          <main ref={content}>
            <header className="row spread">
              {employee ? (
                <div className="employee-heading">
                  <h1>{uiText(menu.find(([key]) => key === nav)?.[1] ?? "我的任务")}</h1>
                  {taskSite() ? (
                    <button disabled={busy} onClick={() => perform(async () => {
                      await call("logout");
                      reset();
                    })}>退出登录</button>
                  ) : !embedded && <a href={organizationUrl}>组织账号 ↗</a>}
                  <small className="employee-compact-member">{s.organization} · {s.me.name}</small>
                </div>
              ) : navigation}
              {nav !== "assistant" && <button
                onClick={() =>
                  perform(async () => {
                    await refresh();
                    onChanged?.();
                    notify("已更新");
                  })
                }
              >
                <RefreshCw />
                刷新
              </button>}
            </header>
            {employee && (s.practice || s.rehearsal) && (
              <p className="employee-practice">
                {uiText("模拟业务数据，演练验收与所有者签收分开记录。")}
              </p>
            )}
            {!employee && s.rehearsal && (
              <div className="callout">
                <b>{s.organization}</b>　{s.me.name}
                　·　模拟业务数据，演练验收与所有者签收分开记录。
                <a href="http://127.0.0.1:46376/">
                  {admin ? "组织管理" : "组织账号"} ↗
                </a>
              </div>
            )}
            {assistantRequested && assistantChecked && !assistantAvailable && (
              <p role="status" className="callout">{uiText("星鳐当前不可用，请联系管理员开通。其他业务功能仍可使用。")}</p>
            )}
            {nav === "assistant" ? (
              assistantAvailable && <div hidden={access.checking}>
                <Assistant
                  key={JSON.stringify([assistantScope, access.accountKey])}
                  accountKey={access.accountKey}
                  request={(data) => call("assistant", data)}
                  onExpired={reset}
                  onUnavailable={hideAssistant}
                  onChanged={onChanged}
                />
              </div>
            ) : s.agency && tabs.some(([k]) => k === nav) ? (
              <Center {...{ s, nav, open, act, selected, choose, busy, go, employee }} />
            ) : admin && s.merchants && operationsNav.some(([key]) => key === nav) ? (
              <Operations key={nav} {...{s, nav, act, busy}} initialMerchant={merchantFilter}
                go={(key, merchant) => {setMerchantFilter(merchant); go(key);}}
                showTask={(id) => {choose(id); go("tasks");}} />
            ) : admin && nav === "people" ? (
              <People s={s} onEdit={(r, personId) => open({ r, personId })} />
            ) : ["groups", "units"].includes(nav) ? (
              <Resources
                s={s}
                nav={nav}
                onEdit={(r) => open({ r })}
                onCreate={() => open({})}
                onStart={(r) => open({ r, start: true })}
              />
            ) : (
              <Tasks {...{ s, nav, selected, choose, busy, act }} />
            )}
          </main>
          {modal && s.agency && (modal.start || modal.merchant) ? (
            <AgencyEdit
              s={s}
              modal={modal}
              cancel={() => open(null)}
              submit={act}
              busy={busy}
            />
          ) : (
            modal && (
              <div className="shade">
                <div className="dialog" role="dialog" aria-modal="true">
                  <div className="row spread">
                    <h2>
                      {modal.start
                        ? "发起任务"
                        : modal.r
                          ? uiText("配置协同") + " · " + modal.r.name
                          : "新建神经节"}
                    </h2>
                    <button onClick={() => open(null)} aria-label="关闭">
                      <X />
                    </button>
                  </div>
                  {modal.start ? (
                    <NewTask
                      s={s}
                      busy={busy}
                      r={modal.r}
                      save={(v) => act("create", v)}
                    />
                  ) : (
                    Editor && (
                      <Editor
                        s={s}
                        personId={modal.personId}
                        busy={busy}
                        r={modal.r}
                        save={(v) => act("configure", v)}
                      />
                    )
                  )}
                </div>
              </div>
            )
          )}
        </div>
      )}
    </>
  );
}
