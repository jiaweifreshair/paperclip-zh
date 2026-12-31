import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, RotateCcw } from "lucide-react";
import { uiText as t } from "@/i18n/workbench";

const suggestions = [
  "我有哪些待办？",
  "记住，下载中心验收要附截图",
  "帮我优化下载中心失败重试流程",
];
const labels = {
  xingyao_list_tasks: "查看待办",
  xingyao_recall: "查找记忆",
  xingyao_remember: "保存记忆",
  xingyao_plan: "生成计划",
  xingyao_save_task: "保存待办",
  xingyao_set_task: "更新待办",
  xingyao_dispatch: "确认派单",
};
const clean = (text) => text.replace(/[\r\n]+/g, " ").trim();

// The transcript lives only in this mounted account and project. The server
// receives the current turn and a scoped preview handle, never the transcript.
export function XingyaoChat({
  project,
  home,
  busy,
  run,
  reload,
  Preview,
  onChanged,
}) {
  const [turns, setTurns] = useState([]);
  const [draft, edit] = useState("");
  const [model, ask] = useState(false);
  const [sources, select] = useState([]);
  const [review, setReview] = useState(null);
  const textarea = useRef(null);
  const retry = useRef(null);
  const log = useRef(null);
  const latest = turns.at(-1);
  const limit = model ? 800 : 180;
  const message = clean(draft);
  const inScope = review && !model && !message;
  useEffect(() => {
    const node = log.current;
    if (node && latest) node.scrollTop = node.lastElementChild.offsetTop;
  }, [latest]);
  function append(question, response) {
    setTurns((prev) => [...prev.slice(-11), { question, ...response }]);
  }
  function setSources(ids) {
    select(ids);
    setReview(null);
  }
  function submit(event) {
    event.preventDefault();
    if (!message || busy || message.length > limit) return;
    const body = {
      action: "chat",
      text: message,
      projectId: project.id,
      sourceIds: model ? [] : sources,
      askModel: model,
      previousDigest: model ? null : (review?.digest ?? null),
    };
    const signature = JSON.stringify(body);
    if (retry.current?.signature !== signature)
      retry.current = { signature, turnId: crypto.randomUUID() };
    run({ ...body, turnId: retry.current.turnId }, async (response) => {
      retry.current = null;
      ask(false);
      edit("");
      append(message, response);
      setReview(response.keepReview ? review : (response.plan ?? null));
      if (response.task || response.tools?.includes("xingyao_remember"))
        await reload();
    });
  }
  function done(data, title, reply) {
    run(data, async (result) => {
      setReview(null);
      append(title, {
        reply,
        task: result.task,
        issueId: result.issueId,
        tools: [
          {
            dispatch: "xingyao_dispatch",
            saveTask: "xingyao_save_task",
            setTask: "xingyao_set_task",
          }[data.action],
        ],
      });
      if (result.issueId) onChanged?.();
      await reload();
    });
  }
  function useExample(example) {
    edit(t(example));
    textarea.current?.focus();
  }
  return (
    <div className="xingyao-chat">
      {!turns.length && (
        <div className="xingyao-welcome">
          <img
            width="44"
            height="44"
            src="/favicon.svg?v=xingyao2"
            alt=""
            draggable={false}
          />
          <div>
            <h2>{t("今天要我帮你处理什么？")}</h2>
            <p>
              {t(
                "告诉我需求，我会参考你的记忆和所选资料。说「添加待办」就能直接记录。",
              )}
            </p>
          </div>
          <div className="row wrap">
            {suggestions.map((example) => (
              <button
                key={example}
                type="button"
                disabled={busy}
                onClick={() => useExample(example)}
              >
                {t(example)}
              </button>
            ))}
          </div>
        </div>
      )}
      {!!turns.length && (
        <div
          className="xingyao-messages"
          role="log"
          aria-label={t("本次对话")}
          ref={log}
        >
          {turns.map((turn, index) => (
            <article key={index}>
              <p className="xingyao-question">{turn.question}</p>
              <div className="xingyao-reply">
                <strong>{home.profile.name}</strong>
                <p>{t(turn.reply)}</p>
                {turn.answered && (
                  <small>{t("模型回答，仅供参考，未执行操作。")}</small>
                )}
                {turn.memories?.length > 0 && (
                  <ul>
                    {turn.memories.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                )}
                {turn.task && (
                  <p>
                    {turn.task.title} ·{" "}
                    {t(turn.task.status === "done" ? "已完成" : "待处理")}
                  </p>
                )}
                {turn.issueId && (
                  <p>
                    {t("工单")}　{turn.issueId}
                  </p>
                )}
                {turn.tasks?.map((task) => {
                  const closed = task.status === "done";
                  return (
                    <div
                      className="row spread wrap assistant-item"
                      key={task.id}
                    >
                      <span>
                        {task.title} · {t(closed ? "已完成" : "待处理")}
                      </span>
                      {turn === latest && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            done(
                              {
                                action: "setTask",
                                id: task.id,
                                revision: task.revision,
                                status: closed ? "todo" : "done",
                              },
                              t(closed ? "重新打开" : "标记完成"),
                              t(closed ? "已重新打开。" : "已标记完成。"),
                            )
                          }
                        >
                          {t(closed ? "重新打开" : "标记完成")}
                        </button>
                      )}
                    </div>
                  );
                })}
                {turn.plan && turn !== latest && <p>{turn.plan.title}</p>}
                {!!turn.tools?.length && (
                  <small className="xingyao-receipt">
                    <Check aria-hidden="true" />
                    {turn.tools
                      .map((tool) => t(labels[tool] ?? tool))
                      .join(" · ")}{" "}
                    · MCP
                  </small>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {inScope && (
        <div className="xingyao-preview">
          <Preview
            key={review.digest}
            plan={review}
            canDispatch={home.canDispatch && !project.personal}
            busy={busy}
            saveTask={() =>
              done(
                { action: "saveTask", digest: review.digest },
                t("保存到我的待办"),
                t("已保存到你的个人待办，未派单。"),
              )
            }
            dispatch={() =>
              done(
                { action: "dispatch", digest: review.digest, confirmed: true },
                t("确认派单"),
                t("已派单"),
              )
            }
          />
        </div>
      )}
      <form className="xingyao-composer" onSubmit={submit}>
        {!model && project.documents.length > 0 && (
          <details>
            <summary>
              {t("选择项目文档（最多 8 份）")} · {sources.length}
            </summary>
            {project.documents.map((doc) => (
              <label className="row" key={doc.id}>
                <input
                  type="checkbox"
                  checked={sources.includes(doc.id)}
                  disabled={
                    busy || (!sources.includes(doc.id) && sources.length >= 8)
                  }
                  onChange={(e) =>
                    setSources(
                      e.target.checked
                        ? [...sources, doc.id]
                        : sources.filter((id) => id !== doc.id),
                    )
                  }
                />
                {doc.title}
              </label>
            ))}
          </details>
        )}
        <textarea
          ref={textarea}
          value={draft}
          autoComplete="off"
          rows={3}
          maxLength={limit}
          disabled={busy}
          placeholder={t(
            model
              ? "仅向模型提问，不执行任务"
              : review
                ? "继续补充，例如「再加上深色模式测试」"
                : "例如，添加待办：明天整理本周用户反馈",
          )}
          aria-label={t("给星鳐发消息")}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault();
              if (!e.repeat) e.currentTarget.form.requestSubmit();
            }
          }}
        />
        <div className="row spread wrap">
          <div className="row wrap">
            {turns.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setTurns([]);
                  setReview(null);
                  edit("");
                  ask(false);
                  select([]);
                  retry.current = null;
                }}
              >
                <RotateCcw />
                {t("新对话")}
              </button>
            )}
            {home.canAskModel && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={model}
                  disabled={busy}
                  onChange={(e) => ask(e.target.checked)}
                />
                {t("仅问模型")}
              </label>
            )}
            <small>
              {draft.length} / {limit}
            </small>
          </div>
          <button
            type="submit"
            className="dark"
            disabled={busy || !message || message.length > limit}
          >
            <ArrowUp />
            {t("发送")}
          </button>
        </div>
        <small>
          {t(
            model
              ? "仅本条问题将发给组织配置的模型服务，可能产生费用。不会发送记忆、文档或对话历史。"
              : "说「记住」可保存偏好。派单需单独确认。离开本次对话后，已保存的记忆和待办仍会保留。",
          )}
        </small>
      </form>
    </div>
  );
}
