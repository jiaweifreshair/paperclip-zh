import { uiText, currentLanguage } from "@/i18n/workbench";
import { useState } from "react";
import { ArrowRight, Check } from "lucide-react";
export const phase = {
  queued: "待执行",
  running: "神经元执行中",
  rehearsed: "演练已验收",
  review: "待复核",
  decision: "待决策",
  accepted: "已验收",
  closed: "已自动交付",
};
const actionLabel = {
  recheck: "发起复验",
  comment: "补充说明",
  review: "复核通过",
  accept: "确认验收",
  return: "退回修改",
  run: "启动执行",
  handover: "移交待办",
};
export const pending = (t) =>
  t.actions.some((a) => a !== "comment" && a !== "recheck");
export const when = (iso) =>
  new Date(iso).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export const number = (t) => t.id.slice(0, 8).toUpperCase();
export function NewTask({ s, r, save, busy }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [selection, set] = useState({});
  const keys = ["reviewers", "deciders", "partners"].filter(
    (k) => r.policy?.[k].length > 1,
  );
  const shops = s.merchants?.filter(m => m.owner === s.me.id && m.active) || [];
  const before = r.needsSales ?? (s.runner === "statistics");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const merchant = shops.find(m => m.id === e.currentTarget.elements.merchant?.value);
        save({
          ...(merchant && {merchantId: merchant.id, merchantRev: merchant.rev}),
          scene: r.scene,
          rev: r.rev,
          title: e.target.goal.value,
          requestId,
          selection,
        });
      }}
    >
      <div className="callout">
        <strong>{r.name}</strong>
        <p>{r.mission || "独立执行"}</p>
        {r.sop && <small>{r.sop}</small>}
      </div>
      {shops.length > 0 && <label>关联商家
        <select name="merchant" aria-label="选择商家">
          <option value="">不关联商家</option>
          {shops.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>}
      <label>
        本次任务目标
        <textarea
          name="goal"
          defaultValue={r.exercise || ""}
          readOnly={!!r.exercise}
          required
          minLength={4}
          maxLength={500}
          placeholder={
            before
              ? "例如，上期 100 件，本期 90 件，请核对销量变化。"
              : "说明需要的成果和验收要求"
          }
        />
      </label>
      {before && (
        <small>本次协同需要核对销量，请写明“上期”和“本期”的件数。</small>
      )}
      {keys.map((k) => (
        <div className="row assign" key={k}>
          <span>
            {uiText({ reviewers: "复核人", deciders: "决策人", partners: "协作人" }[k])}
          </span>
          {r.policy[k].map((id) => {
            const a = selection[k] || r.policy[k];
            return (
              <button
                type="button"
                key={id}
                className={a.includes(id) ? "active" : ""}
                onClick={() =>
                  set({
                    ...selection,
                    [k]: a.includes(id)
                      ? a.filter((i) => i !== id)
                      : [...a, id],
                  })
                }
              >
                {s.people.find((p) => p.id === id)?.name || "已停用"}
              </button>
            );
          })}
        </div>
      ))}
      <footer>
        <small>本单沿用授权范围</small>
        <button className="dark" disabled={busy}>
          确认派单
          <ArrowRight />
        </button>
      </footer>
    </form>
  );
}
function Actions({ task, s, act, busy }) {
  const [note, set] = useState("");
  const [person, to] = useState("");
  const policy = s.resources.find((r) => r.scene === task.scene)?.policy;
  const field =
    task.phase === "review"
      ? "reviewers"
      : task.phase === "queued" || task.participants?.mode === "manual"
        ? "owners"
        : "deciders";
  const canPass =
    s.admin &&
    !s.rehearsal &&
    task.waiting &&
    ["queued", "review", "decision"].includes(task.phase);
  if (!task.actions.length && !canPass) return null;
  const send = (a) => act(a, { id: task.id, rev: task.rev, note, person });
  return (
    <div className="actions">
      {task.actions.includes("recheck") && (
        <small>复验沿用本单的神经元交付，保留上一轮记录，不会重复派单。</small>
      )}
      {(task.actions.some((a) => a !== "run") || canPass) && (
        <textarea
          rows={3}
          aria-label="处理意见"
          maxLength={500}
          placeholder="填写处理意见或退回理由，至少 5 个字"
          value={note}
          onChange={(e) => set(e.target.value)}
        />
      )}
      <div className="row wrap">
        {task.actions.map((a) => (
          <button
            key={a}
            disabled={
              busy ||
              (a !== "run" && note.trim().length < (a === "comment" ? 1 : 5))
            }
            className={
              ["run", "accept", "review"].includes(a)
                ? "dark"
                : a === "return"
                  ? "warn"
                  : ""
            }
            onClick={() => send(a)}
          >
            {(s.rehearsal || s.practice) && a === "accept"
              ? "确认演练验收"
              : a === "run" && task.round > 1
                ? "按意见重做"
                : uiText(actionLabel[a])}
          </button>
        ))}
        {canPass && (
          <>
            <select
              aria-label="新处理人"
              value={person}
              onChange={(e) => to(e.target.value)}
            >
              <option value="">选择移交人</option>
              {s.people
                .filter(
                  (p) =>
                    policy?.[field].includes(p.id) &&
                    !task.waiting.includes(p.id),
                )
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
            <button
              disabled={!person || busy || note.trim().length < 5}
              onClick={() => send("handover")}
            >
              移交待办
            </button>
          </>
        )}
      </div>
    </div>
  );
}
function Acceptance({ task, practice }) {
  const trace = task.trace ?? [];
  const redone = task.phase === "accepted" && task.round > 1 &&
    trace.some((event) => event.label === "退回修改" && event.round < task.round);
  const rounds = redone ? trace.filter((event) => event.label === "汇总交付") : [];
  const current = rounds.filter((event) => event.round === task.round);
  const result = current.length === 1 ? current[0].note?.trim() : null;
  const acceptance = practice && trace.findLast((event) =>
    event.label === "验收通过" && (!redone || event.round === task.round));

  // The single-step workflow stores up to six D01 draft excerpts together.
  // Suppress only a matching generated recap, never a separate rationale.
  let evidence = task.evidence;
  if (result && evidence) {
    const excerpts = rounds.slice(-6).map((event) => "D01: " + event.note?.trim().slice(0, 400));
    if (evidence === excerpts.join(" | ").trim() || evidence === excerpts.at(-1).trim()) {
      evidence = null;
    }
  }
  return (
    <div className="callout">
      {result && (
        <>
          <b>{currentLanguage() === "en" ? "Accepted result for this round" : "本轮已验收成果"}</b>
          <p>{result}</p>
        </>
      )}
      <b>验收依据</b>
      <p>{acceptance?.note || task.memory}</p>
      {evidence && <small>{evidence}</small>}
    </div>
  );
}

export function Tasks({ s, nav, selected, choose, act, busy }) {
  const todo = s.tasks.filter(pending);
  const list =
    nav === "todo"
      ? todo
      : nav === "knowledge"
        ? s.tasks.filter((t) => t.memory)
        : s.tasks;
  const t = list.find((t) => t.id === selected) || list[0];

  const people = t?.waiting
    ?.map((id) => s.people?.find((p) => p.id === id)?.name)
    .filter(Boolean)
    .join("、");
  const trace = t?.trace || [];
  const last = trace.findLast((r) => r.label === "汇总交付");
  const phaseLabel = (key) => uiText(s.practice && key === "accepted" ? phase.rehearsed : phase[key]);
  return (
    <>
      {!t ? (
        <div className="panel empty">
          <Check />
          {nav === "todo"
            ? "当前没有待我处理的事项"
            : nav === "knowledge"
              ? "完成验收后可在这里查看依据"
              : "暂无任务"}
        </div>
      ) : (
        <div className="split">
          <div className="panel list">
            <div className="row spread">
              <strong>
                {nav === "knowledge"
                  ? "验收成果"
                  : nav === "todo"
                    ? "待我处理"
                    : "最近任务"}
              </strong>
              <small>{list.length} 项</small>
            </div>
            {list.map((a) => (
              <button
                className={a.id === t.id ? "selected" : ""}
                key={a.id}
                onClick={() => choose(a.id)}
              >
                <div className="row spread">
                  <b>{a.name}</b>
                  <span className={"badge " + a.phase}>{phaseLabel(a.phase)}</span>
                </div>
                {a.merchantName && <small>{a.merchantName}</small>}
                <p>{a.title}</p>
                <small>
                  {a.issue ? a.issue + " · " : ""}#{number(a)}　·　{currentLanguage() === "en" ? "Round " + a.round : "第 " + a.round + " 轮"}
                </small>
              </button>
            ))}
          </div>
          <div className="panel detail">
            <div className="row spread">
              <div className="row">
                <span className={"badge " + t.phase}>{phaseLabel(t.phase)}</span>
                <small>
                  {t.issue ? t.issue + " · " : ""}#{number(t)}　·　{currentLanguage() === "en" ? "Round " + t.round : "第 " + t.round + " 轮"}
                </small>
              </div>
              <small>
                {t.needsTransfer
                  ? "需重新移交"
                  : people
                    ? uiText("等待") + " " + people
                    : t.name}
              </small>
            </div>
            {t.merchantName && <small>{uiText("关联商家")} · {t.merchantName}</small>}
            <h2>{t.title}</h2>
            {s.rehearsal && s.admin && t.issue && (
              <a
                href={`/CMP/business-flows?tab=cases&case=${encodeURIComponent(t.id)}`}
              >
                查看 {t.issue} 原案卷 ↗
              </a>
            )}
            {nav === "knowledge" && t.memory ? (
              <Acceptance task={t} practice={s.practice} />
            ) : (
              last && (
                <div className="callout">
                  <div className="row spread">
                    <b>{t.phase === "queued" ? "上一轮成果" : "交付成果"}</b>
                    <small>
                      {last.actor} ·{" "}
                      {last.runner === "statistics" ? "本机计算" : "模型推理"}
                    </small>
                  </div>
                  <p>{last.note}</p>
                </div>
              )
            )}
            <Actions key={t.id + t.rev} task={t} s={s} act={act} busy={busy} />
            <div className="row spread track-head">
              <strong>协同记录</strong>
              <small>{trace.length} 条</small>
            </div>
            <div className="trace">
              {[...trace].reverse().map((a, i) => (
                <div key={i} className="event">
                  <i />
                  <div>
                    <div className="row">
                      <b>{a.actor}</b>
                      <span>{uiText(a.label)}</span>
                      <small>{when(a.at)}</small>
                    </div>
                    <p>{a.note}</p>
                    {a.receipt && (
                      <small>
                        {[uiText(a.receipt.toolName), a.receipt.model, a.receipt.outputTokens != null ?
                          `${uiText("输入")} ${a.receipt.inputTokens} / ${uiText("输出")} ${a.receipt.outputTokens} ${uiText("词元")}` : null,
                          uiText("配置") + " " + a.receipt.version].filter(Boolean).join(" · ")}
                      </small>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
