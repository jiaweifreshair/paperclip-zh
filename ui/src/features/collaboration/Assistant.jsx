import { useEffect, useRef, useState } from "react";
import { XingyaoChat } from "./XingyaoChat";
import { RefreshCw } from "lucide-react";
import { displayLocale, uiText as t } from "@/i18n/workbench";
import { trackPendingWrite } from "@/lib/reload-safety";

const activity = {
  profile: "已更新总助设置",
  saveTask: "已添加个人待办",
  setTask: "已更新待办状态",
  removeTask: "已删除个人待办",
  plan: "生成计划",
  dispatch: "已派单",
  remember: "已保存记忆",
  forget: "已删除记忆",
};
const scenarios = {
  auto: "自动识别",
  personal: "日常事务",
  research: "资料调研",
  operations: "运营分析",
  development: "产品研发",
};

// A pilot server rejects the availability action. Never retry authentication
// errors or read a modern member's private home just to show a menu item.
export async function assistantAccess(request) {
  let result;
  try {
    result = await request({ action: "availability" });
  } catch (e) {
    if (e.status !== 422) throw e;
    result = await request({ action: "home" });
  }
  return { enabled: result?.enabled === true, accountKey: result?.accountKey };
}

const stages = {
  D00: "产品运营收集反馈", D01: "产品经理分析需求", G01: "确认需求",
  D02: "开发修复", D03: "独立测试", G03: "确认测试结论",
  D04: "运维检查发布与回滚方案", G04: "等待发布审批", RELEASE: "记录发布结果",
  G_RELEASE: "确认线上版本", D05: "产品运营复验", G05: "验收与反馈",
};

function Recent({ events = [] }) {
  return (
    <details>
      <summary>{t("最近操作")}</summary>
      {events.length === 0 && <small>{t("暂无操作记录")}</small>}
      {events.map(({ kind, createdAt, issueId }, index) => (
        <div className="row spread wrap" key={index}>
          <span>{t(activity[kind] ?? kind)} {issueId}</span>
          <small>{new Date(createdAt).toLocaleString(displayLocale())}</small>
        </div>
      ))}
    </details>
  );
}

function Settings({ profile, busy, save }) {
  const [name, rename] = useState(profile.name);
  const [style, change] = useState(profile.style);
  return (
    <>
      <div className="assistant-fields">
        <label>{t("总助名称")}
          <input autoComplete="off" value={name} maxLength={20} disabled={busy}
            onChange={(e) => rename(e.target.value)} />
        </label>
        <label>{t("步骤说明")}
          <select value={style} disabled={busy} onChange={(e) => change(e.target.value)}>
            <option value="standard">{t("标准")}</option>
            <option value="concise">{t("简洁")}</option>
          </select>
        </label>
      </div>
      <div className="row wrap spread">
        <small>{t("设置仅对当前账号生效，已保存的待办保持原样。")}</small>
        <button className="dark" disabled={busy || !name.trim() ||
          (name.trim() === profile.name && style === profile.style)}
          onClick={() => save({ action: "profile", name: name.trim(), style })}>
          {t("保存设置")}
        </button>
      </div>
    </>
  );
}

function Steps({ steps }) {
  return (
    <ol>
      {steps.map(({ role, task }, index) => (
        <li key={index}><strong>{role}</strong> · {task}</li>
      ))}
    </ol>
  );
}

function PersonalTasks({ tasks = [], busy, save }) {
  const [removing, select] = useState(null);
  return (
    <>
      <small>{t("待办仅自己可见，保存和完成待办都不会派单。")}</small>
      {!tasks.length && <p>{t("暂无个人待办。生成计划后，可以在这里跟进。")}</p>}
      {tasks.map(({ id, title, scenario, status, revision, objective, acceptance, steps }) => {
        const done = status === "done";
        return (
          <section key={id} className="assistant-task">
            <details>
              <summary>{title}</summary>
              <p>{objective}</p>
              <p><strong>{t("验收条件")}</strong>　{acceptance}</p>
              <Steps steps={steps} />
            </details>
            <div className="row spread wrap">
              <small>{t(scenarios[scenario])} · {t(done ? "已完成" : "待处理")}</small>
              {removing === id ? (
                <div className="row wrap">
                  <button disabled={busy} onClick={() => select(null)}>{t("取消")}</button>
                  <button className="warn" disabled={busy} onClick={() =>
                    save({ action: "removeTask", id, revision }, () => select(null))
                  }>{t("确认删除")}</button>
                </div>
              ) : (
                <div className="row wrap">
                  <button disabled={busy} onClick={() =>
                    save({ action: "setTask", id, revision, status: done ? "todo" : "done" })
                  }>{t(done ? "重新打开" : "标记完成")}</button>
                  <button disabled={busy} onClick={() => select(id)}>{t("删除")}</button>
                </div>
              )}
            </div>
          </section>
        );
      })}
    </>
  );
}

function Memories({ home, busy, save }) {
  const [text, edit] = useState("");
  const [removing, select] = useState(null);
  const event = useRef(null);
  function remember() {
    const value = text.trim();
    if (event.current?.text !== value) {
      event.current = { action: "remember", eventId: crypto.randomUUID(), text: value };
    }
    save(event.current, () => {
      edit("");
      event.current = null;
    });
  }
  return (
    <>
      <div>
        <h2>{t("已确认的个人记忆")}</h2>
        <small>{t("记忆保存在服务端，供你的助理参考。请勿填写密码、密钥或敏感信息。")}</small>
      </div>
      <textarea
        autoComplete="off"
        aria-label={t("新记忆")}
        placeholder={t("例如，验收报告先列问题，再写建议。")}
        value={text}
        onChange={(e) => edit(e.target.value)}
        disabled={busy}
        maxLength={180}
      />
      <div className="row wrap spread">
        <small>{text.length} / 180</small>
        <button className="dark" disabled={busy || !text.trim()} onClick={remember}>
          {t("确认记住")}
        </button>
      </div>
      {home.memories.length === 0 && <small>{t("还没有已确认的记忆")}</small>}
      {home.memories.map((item) => (
        <div key={item.id} className="assistant-item row spread wrap">
          <p>{item.text}</p>
          {removing === item.id ? (
            <div className="row">
              <button disabled={busy} onClick={() => select(null)}>{t("取消")}</button>
              <button className="warn" disabled={busy} onClick={() =>
                save({ action: "forget", id: item.id }, () => select(null))
              }>{t("确认删除")}</button>
            </div>
          ) : (
            <button disabled={busy} onClick={() => select(item.id)}>{t("忘记")}</button>
          )}
        </div>
      ))}
    </>
  );
}

function SkillPreview({ stages: preview }) {
  if (!Array.isArray(preview)) return null;
  const groups = preview.filter((entry) => Array.isArray(entry?.skills) && entry.skills.length);
  if (!groups.length) return null;
  return (
    <details className="assistant-skill-preview">
      <summary>{t("技能预览 · 按需选择")}</summary>
      <small>{t("以下技能尚未执行。每一步开始时，星鳐会根据实际任务自动选择技能。")}</small>
      {groups.map(({ step, role, skills }) => (
        <section key={step}>
          <strong><code>{step}</code> · {t(role)}</strong>
          <ul>
            {skills.map(({ name, family, title, reason }) => (
              <li key={family + "/" + name}>
                {title && title !== name && <strong>{t(title)} </strong>}
                <code>{name}</code>
                <p>{t(reason)}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}

function Preview({ plan, canDispatch, busy, dispatch, saveTask }) {
  const [checked, check] = useState(false);
  const assignable = canDispatch && plan.canDispatch && (!plan.scenario || plan.scenario === "development");
  return (
    <>
      <details>
        <summary>{t("仅供本人查看的参考资料")} · {plan.references.length}</summary>
        {plan.references.length === 0 && <p>{t("没有匹配的资料")}</p>}
        {plan.references.map(({ title, excerpt }, index) => (
          <div className="assistant-item" key={index}>
            <strong>{title}</strong>
            <p>{excerpt}</p>
          </div>
        ))}
      </details>
      <div>
        <h2>{plan.scenario && t(scenarios[plan.scenario])}
          {plan.scenario ? " · " : ""}{t("建议步骤")}</h2>
        <Steps steps={plan.steps} />
      </div>
      <SkillPreview stages={plan.skillPreview} />
      <section className="assistant-share">
        <h2>{t(assignable ? "派单时会分享以下三项" : "我的计划")}</h2>
        <p><strong>{t("任务标题")}</strong>　{plan.title}</p>
        <p><strong>{t("目标")}</strong>　{plan.objective}</p>
        <p><strong>{t("验收条件")}</strong>　{plan.acceptance}</p>
      </section>
      {plan.canSave && (
        <div className="row wrap spread">
          <small>{t("保存到个人待办后，仅自己可见，不会自动派单。")}</small>
          <button className={assignable ? "" : "dark"} disabled={busy} onClick={saveTask}>
            {t("保存到我的待办")}
          </button>
        </div>
      )}
      {assignable ? (
        <div className="row wrap spread">
          <label className="row">
            <input type="checkbox" checked={checked} disabled={busy}
              onChange={(e) => check(e.target.checked)} />
            {t("我已核对，允许分享给项目成员")}
          </label>
          <button className="dark" disabled={busy || !checked} onClick={dispatch}>
            {t("确认派单")}
          </button>
        </div>
      ) : !plan.canSave && <p>{t("当前仅可预览。请联系管理员核对派单权限和项目流程。")}</p>}
    </>
  );
}

// Keep the requirement, source selection and confirmation scoped to one project.
// The digest identifies the exact server-side preview. Never resend the excerpts.
function Requirement({ project, busy, run, canDispatch, onChanged, saveTask, personalizable }) {
  const [scenario, choose] = useState("auto");
  const [text, edit] = useState("");
  const [sourceIds, select] = useState([]);
  const [plan, preview] = useState(null);
  const [receipt, finish] = useState(null);
  const documents = project.documents;
  if (receipt) {
    return (
      <div role="status">
        <h2>{t("已派单")}</h2>
        <p>{t("工单")}　{receipt.issueId}</p>
        {receipt.step && <p>{t("当前步骤")}　{t(stages[receipt.step] ?? receipt.step)}</p>}
        <button onClick={() => { finish(null); edit(""); select([]); choose("auto"); }}>{t("安排新任务")}</button>
      </div>
    );
  }
  return (
    <>
      {personalizable && (
        <label>{t("任务类型")}
          <select value={scenario} disabled={busy} onChange={(e) => { choose(e.target.value); preview(null); }}>
            {Object.entries(scenarios).map(([value, label]) => (
              <option key={value} value={value}>{t(label)}</option>
            ))}
          </select>
        </label>
      )}
      <textarea
        autoComplete="off"
        aria-label={t("任务需求")}
        placeholder={t("例如，整理本周客户反馈，列出最需要跟进的三件事。")}
        maxLength={160}
        value={text}
        disabled={busy}
        onChange={(e) => { edit(e.target.value); preview(null); }}
      />
      <small>{t("输入 5 至 160 字。总助会参考你的记忆、可用的项目知识和勾选的文档。请勿填写敏感信息。")}</small>
      {documents.length > 0 && (
        <details>
          <summary>{t("选择项目文档（最多 8 份）")} · {sourceIds.length}</summary>
          {documents.map(({ id, title }) => {
            const checked = sourceIds.includes(id);
            return (
              <label key={id} className="row">
                <input type="checkbox" checked={checked} disabled={busy || (!checked && sourceIds.length >= 8)}
                  onChange={() => {
                    select(checked ? sourceIds.filter((item) => item !== id) : [...sourceIds, id]);
                    preview(null);
                  }} />
                {title}
              </label>
            );
          })}
        </details>
      )}
      {!plan ? (
        <div className="row spread wrap">
          <small>{text.length} / 160</small>
          <button className="dark" disabled={busy || text.trim().length < 5} onClick={() =>
            run({ action: "plan", projectId: project.id, text: text.trim(), sourceIds,
              ...(personalizable && { scenario }) }, preview)
          }>{t("生成计划")}</button>
        </div>
      ) : (
        <Preview {...{ plan, canDispatch, busy }}
          saveTask={() => saveTask(plan.digest)}
          dispatch={() => run({ action: "dispatch", digest: plan.digest, confirmed: true }, (result) => {
            preview(null);
            finish(result);
            onChanged?.();
          })}
        />
      )}
    </>
  );
}

export function Assistant({ request, accountKey, onExpired, onUnavailable, onChanged }) {
  const [home, show] = useState(null);
  const [busy, wait] = useState(true);
  const [error, warn] = useState("");
  const [tab, view] = useState("chat");
  const [projectId, choose] = useState("");
  const active = useRef(false);
  const lock = useRef(false);
  const owner = useRef(accountKey);

  // Bind every action, including the refresh after a write, to the session
  // that supplied this page. Never recover a failed write as a different user.
  function send(data) {
    return request(owner.current ? { ...data, accountKey: owner.current } : data);
  }
  function load(result) {
    if (!active.current) return;
    if (!result?.enabled || (owner.current && result.accountKey !== owner.current)) {
      show(null);
      onUnavailable();
      return;
    }
    owner.current = result.accountKey;
    show(result);
    if (!result.projects.some((p) => p.id === projectId)) choose("");
  }
  async function run(data, apply) {
    if (lock.current || !active.current) return;
    lock.current = true;
    wait(true);
    warn("");
    const done = data.action === "home" ? null : trackPendingWrite();
    try {
      const result = await send(data);
      if (active.current && result?.enabled === false) {
        show(null);
        return onUnavailable();
      }
      if (active.current) await apply(result);
    } catch (e) {
      if (!active.current) return;
      if (e.status === 401 || e.status === 403) {
        show(null);
        if (e.status === 401) return onExpired();
        return onUnavailable();
      }
      warn(t(e.status ? e.message : "暂时无法连接助理，请稍后重试。"));
    } finally {
      done?.();
      lock.current = false;
      if (active.current) wait(false);
    }
  }
  function refresh() {
    run({ action: "home" }, load);
  }
  useEffect(() => {
    active.current = true;
    refresh();
    return () => { active.current = false; };
  }, []);

  function save(data, reset) {
    run(data, async () => {
      reset?.();
      show(null);
      load(await send({ action: "home" }));
    });
  }
  const projects = home?.projects ?? [];
  const project = projects.find((p) => p.id === projectId) ?? projects.find((p) => p.personal) ??
    (projects.length === 1 ? projects[0] : null);
  const personalizable = !!home?.profile;
  const tabs = [
    ...(home?.conversation && projects.length ? [["chat", "对话"]] : []),
    ...(projects.length ? [["plan", "安排任务"]] : []),
    ...(personalizable ? [["tasks", "我的待办"]] : []),
    ["memories", "我的记忆"],
    ...(personalizable ? [["profile", "总助设置"]] : []),
  ];
  const selected = tabs.some(([key]) => key === tab) ? tab : tabs[0][0];
  return (
    <section className="panel zhimai-assistant" aria-label={t("星鳐")} aria-busy={busy}>
      <div className="row spread wrap">
        <div>
          <h2>{home?.profile?.name ?? t("星鳐")}</h2>
          {home?.memberName && <small>{home.memberName} · {t("个人空间")}</small>}
        </div>
        <button disabled={busy} onClick={refresh}><RefreshCw />{t("刷新")}</button>
      </div>
      {busy && <small role="status">{t("正在处理…")}</small>}
      {error && <p role="alert">{error}</p>}
      {home?.enabled && (
        <>
          {personalizable && (
            <small>{t("记忆和待办仅当前账号可见。确认派单后，项目成员才能看到任务摘要。")}</small>
          )}
          <div className="row wrap">
            {tabs.map(([key, label]) => (
              <button key={key} className={selected === key ? "active" : ""} aria-pressed={selected === key}
                disabled={busy} onClick={() => view(key)}>{t(label)}</button>
            ))}
          </div>
          {selected === "memories" && <Memories {...{ home, busy, save }} />}
          {selected === "profile" && <Settings key={JSON.stringify(home.profile)} profile={home.profile} {...{ busy, save }} />}
          {selected === "tasks" && <PersonalTasks tasks={home.tasks} {...{ busy, save }} />}
          {(selected === "plan" || selected === "chat") && (
            <>
              {(selected==="plan" || projects.length>1) && <label>{t(personalizable ? "使用范围" : "选择项目")}
                <select value={project?.id ?? ""} onChange={(e) => choose(e.target.value)} disabled={busy}>
                  {!project && <option value="">{t("请选择项目")}</option>}
                  {projects.map(({ id, name, personal }) => (
                    <option key={id} value={id}>{personal ? t("个人空间") : name}</option>
                  ))}
                </select>
              </label>}
              {personalizable && projects.length > 1 &&
                <small>{t("切换范围会清空草稿。选择有派单权限的项目后，可提交研发计划。")}</small>}
              {project && selected==="chat" && <XingyaoChat
                key={JSON.stringify([project.id, project.documents,home.accountKey])}
                {...{project,home,busy,run,Preview,onChanged}} reload={async()=>load(await send({action:"home"}))} />}
              {project && selected==="plan" && <Requirement
                key={JSON.stringify([project.id, project.documents, home.profile, home.memories.map((m) => m.id)])}
                {...{ project, busy, run, onChanged, personalizable }}
                saveTask={(digest) => save({ action: "saveTask", digest }, () => view("tasks"))}
                canDispatch={!project.personal && home.canDispatch} />}
            </>
          )}
          <Recent events={home.events} />
        </>
      )}
    </section>
  );
}
