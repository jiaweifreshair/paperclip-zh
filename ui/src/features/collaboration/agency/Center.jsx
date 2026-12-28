import { useState, useMemo } from "react";
import {
  CheckCheck,
  Inbox,
  Store,
  ChartNoAxesCombined,
  ClipboardList,
  Plus,
  History,
} from "lucide-react";
import { summary, ratio, duration, titles } from "./stats.mjs";
import { Values } from "./Edit";
import { modes } from "../Resources";
const moment = (x) =>
  new Date(x).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export const tabs = [
  ["center", "任务中心", ClipboardList],
  ["inbox", "待我处理", Inbox],
  ["stores", "商家管理", Store],
  ["stats", "人效统计", ChartNoAxesCombined],
  ["archive", "交付记录", CheckCheck],
];
export const historyTab = ["knowledge", "原案卷", History];
const caption = {
  review: "复核通过",
  accept: "确认验收",
  return: "退回修改",
  retry: "重新核验",
  run: "启动执行",
  effect: "保存回填",
  handover: "移交待办",
};
const pending = (t) => t.actions.some((k) => k !== "effect");
export const pendingCount = (tasks) => tasks.filter(pending).length;
function Grid({ columns, rows }) {
  return (
    <div className="shopTable">
      <table>
        <thead>
          <tr>
            {columns.map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([key, ...cells]) => (
            <tr key={key}>
              {cells.map((v, j) => (
                <td key={columns[j]}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p className="empty">没有符合条件的记录</p>}
    </div>
  );
}
function Staff({ tasks }) {
  const { total, people, owners, agents, stores } = useMemo(
    () => summary(tasks),
    [tasks],
  );
  const completion = total.done + total.auto;
  return (
    <>
      <div className="shopNumbers">
        {[
          ["任务", total.total],
          ["演练验收", total.done],
          ["自动交付", total.auto],
          ["按时完成", ratio(total.ontime, completion)],
          ["首次通过", ratio(total.first, total.done)],
          ["退回率", ratio(total.returned, total.total)],
          ["平均流转", duration(total.ms, completion)],
        ].map(([k, v]) => (
          <span key={k}>
            <small>{k}</small>
            <strong>{v}</strong>
          </span>
        ))}
      </div>
      <h2>负责人负荷</h2>
      <Grid
        columns={[
          "负责人",
          "店铺",
          "任务",
          "未完成",
          "逾期未完",
          "校验拦截",
          "已验收",
          "自动交付",
          "按时完成率",
        ]}
        rows={owners.map((x) => [
          x.id,
          x.name,
          x.shops.size,
          x.total,
          x.total - x.done - x.auto,
          x.late,
          x.blocked,
          x.done,
          x.auto,
          ratio(x.ontime, x.done + x.auto),
        ])}
      />
      <h2>人员操作与工时</h2>
      <Grid
        columns={[
          "组织成员",
          "派单",
          "复核通过",
          "验收",
          "退回",
          "效果回填",
          "已填报耗时",
        ]}
        rows={people.map((x) => [
          x.id,
          x.name,
          x.created,
          x.review,
          x.accept,
          x.returned,
          x.feedback,
          x.count ? x.mins + " 分钟 / " + x.count + " 次" : "未填报",
        ])}
      />
      <h2>神经元执行</h2>
      <Grid
        columns={["岗位", "店铺", "分配次数", "有效运行", "平均流转时间"]}
        rows={agents.map((x) => [
          x.id,
          x.name,
          x.shops.size,
          x.assigned,
          x.done,
          duration(x.ms, x.done),
        ])}
      />
      <h2>商家跟进</h2>
      <Grid
        columns={[
          "店铺",
          "任务",
          "已完成",
          "退回过",
          "已回填",
          "已采纳",
          "待跟进",
        ]}
        rows={stores.map((x) => [
          x.id,
          x.code + " · " + x.name,
          x.total,
          x.done + x.auto,
          x.returned,
          x.feedback,
          x.adopted,
          x.done + x.auto - x.feedback,
        ])}
      />
      <small>
        按当前筛选范围统计。首次通过率只统计已验收任务，退回率以全部任务为分母。按时完成率与平均流转按已结束的任务计算。人工分钟来自主动填报，未填不计。岗位用时包含排队，重做按实际轮次统计。演练数据不能直接推算节省的工时。
      </small>
    </>
  );
}
function Controls({ t, s, act, busy }) {
  const [key, replace] = useState(() => crypto.randomUUID());
  const [effect, toggle] = useState(false);
  const redo = t.phase === "returned";
  const back = t.actions.includes("effect");
  if (!t.actions.length && !t.candidates.length) return null;
  const doIt = async (e) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget),
      action = e.nativeEvent.submitter.value;
    const body = {
      action,
      id: t.id,
      rev: t.rev,
      note: data.get("note"),
      requestId: key,
      minutes: Number(data.get("minutes")),
    };
    if (action === "effect" || (action === "run" && redo))
      body.values = s.agency.fields[t.kind].map((_, i) =>
        data.get("v" + i) === "" ? null : Number(data.get("v" + i)),
      );
    if (action === "effect") {
      body.adopted = data.get("adopted");
      body.period = data.get("period");
    }
    if (action === "handover") body.person = data.get("person");
    const ok = await act("agency-action", body);
    if (ok) toggle(false);
  };
  if (back && !effect)
    return (
      <button onClick={() => toggle(true)}>
        {t.effect ? "更新商家效果" : "回填商家效果"}
      </button>
    );
  return (
    <form
      className="shopActions"
      onSubmit={doIt}
      onChange={() => replace(crypto.randomUUID())}
    >
      {t.candidates.length > 0 && (
        <label>
          移交给
          <select name="person" required={!t.actions.length}>
            <option value="">选择同职责成员</option>
            {s.people
              .filter((p) => t.candidates.includes(p.id))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {back && (
        <div className="shopFields">
          <label>
            采纳情况
            <select
              name="adopted"
              defaultValue={t.effect?.adopted || "testing"}
            >
              <option value="testing">观察中</option>
              <option value="yes">已采纳</option>
              <option value="no">未采纳</option>
            </select>
          </label>
          <label>
            观察日期
            <input
              name="period"
              type="date"
              defaultValue={t.effect?.period}
              required
            />
          </label>
        </div>
      )}
      {(back || redo) && (
        <Values
          fields={s.agency.fields}
          kind={t.kind}
          values={back ? t.effect?.values : t.values}
        />
      )}
      <label>
        {back ? "记录采纳的动作与结果" : "处理意见"}
        <textarea
          aria-label="处理意见"
          required
          name="note"
          minLength={t.phase === "queued" ? 2 : 5}
          maxLength={300}
          placeholder="填写核对依据、退回原因或操作说明"
          defaultValue={back ? t.effect?.note : ""}
        />
      </label>
      <div className="row spread wrap">
        <label className="row">
          人工分钟
          <input
            name="minutes"
            type="number"
            min="1"
            max="1440"
            placeholder="选填"
          />
        </label>
        <div className="row wrap">
          {back && (
            <button type="button" onClick={() => toggle(false)}>
              取消
            </button>
          )}
          {t.candidates.length > 0 && (
            <button disabled={busy} value="handover">
              移交待办
            </button>
          )}
          {t.actions
            .slice()
            .reverse()
            .map((k) => (
              <button
                key={k}
                disabled={busy}
                value={k}
                className={k === "return" ? "warn" : "dark"}
              >
                {k === "run" && redo
                  ? "重新执行"
                  : k === "retry" && t.canResume
                    ? "恢复原工单"
                    : caption[k]}
              </button>
            ))}
        </div>
      </div>
    </form>
  );
}
function Detail({ t, s, act, busy }) {
  const { fields } = s.agency;
  const history = t.history;
  return (
    <div className="panel detail shopDetail">
      <div className="row spread wrap">
        <span className={"badge " + t.phase}>{titles[t.phase]}</span>
        <small>
          {t.code} · #{t.id.slice(0, 8).toUpperCase()} · 第 {t.round} 轮
        </small>
      </div>
      <h2>{t.title}</h2>
      <p>
        {t.merchant}　{t.period}　{t.priority === "high" ? "优先" : "普通"}
      </p>
      <p>
        {t.ownerName} · {t.name} · {modes[t.mode]}
      </p>
      <small>
        截止 {moment(t.due)}　{t.ended ? "完成 " + moment(t.ended) : ""}
      </small>
      <div className="shopExample">
        <strong>验收依据</strong>
        <div>
          {fields[t.kind].map((f, i) => f + " " + t.values[i]).join("　")}
        </div>
        <small>{t.formula}</small>
      </div>
      {t.error && (
        <div role="alert" className="noticeError">
          {t.error}。该单暂停交付。
        </div>
      )}
      {t.summary && (
        <div className="callout">
          <strong>{t.summary}</strong>
          <small>
            本轮已核验 {t.slots.filter((x) => x.result).length} /{" "}
            {t.slots.length} 个岗位，店铺与指标一致。
          </small>
        </div>
      )}
      {t.slots.map((x) => (
        <div className="shopProof" key={x.agent}>
          <div className="row spread wrap">
            <b>{x.name}</b>
            {x.issue && s.admin ? (
              <a
                href={"/CMP/issues/" + x.issue}
                target="_blank"
                rel="noreferrer"
              >
                {x.issue} ↗
              </a>
            ) : (
              <small>{x.issue || "待派发"}</small>
            )}
          </div>
          {x.result && (
            <>
              <p>{x.result.advice}</p>
              <details>
                <summary>运行凭据 · {x.result.model}</summary>
                <small>运行号　{x.result.runId}</small>
                <small>请求号　{x.result.response}</small>
              </details>
            </>
          )}
        </div>
      ))}
      {t.effect && (
        <div className="shopExample">
          <strong>商家效果 · {t.effect.period}</strong>
          <p>
            {
              { yes: "已采纳", no: "未采纳", testing: "观察中" }[
                t.effect.adopted
              ]
            }
            　{t.effect.summary}
          </p>
          <small>
            相比派单时　
            {t.effect.delta
              .map(
                (n) =>
                  (n > 0 ? "+" : "") +
                  (t.kind === "media"
                    ? (n / 10000).toFixed(4)
                    : (n / 100).toFixed(2) + " 个百分点"),
              )
              .join("，")}
          </small>
          <p>{t.effect.note}</p>
        </div>
      )}
      <Controls key={t.id + "-" + t.rev} {...{ t, s, act, busy }} />
      <details open>
        <summary>流转记录 · {t.trace.length} 条</summary>
        {t.trace
          .slice()
          .reverse()
          .map((e, i) => (
            <div key={i} className="shopEvent">
              <small>
                {moment(e.at)}　{e.actor} · 第 {e.round} 轮
                {e.minutes ? " · " + e.minutes + " 分钟" : ""}
              </small>
              <b>{e.label}</b>　{e.note}
            </div>
          ))}
      </details>
      {history.map((entry) => (
        <details key={entry.round}>
          <summary>第 {entry.round} 轮原始交付 · 已退回</summary>
          <p>
            {fields[t.kind].map((f, i) => f + " " + entry.values[i]).join("　")}
          </p>
          <b>{entry.summary}</b>
          {entry.slots.map((slot) => (
            <div key={slot.agent}>
              <p>
                {slot.name} · {slot.result?.advice}
              </p>
              <small>
                {slot.issue}　{slot.result?.runId}
              </small>
            </div>
          ))}
        </details>
      ))}
    </div>
  );
}
export function Center({ s, nav, open, act, selected, choose, busy, go, employee }) {
  const { tasks, stores, canManage } = s.agency;
  const [q, setQ] = useState(""),
    [shop, setShop] = useState(""),
    [phase, setPhase] = useState(""),
    [owner, setOwner] = useState(""),
    [deadline, setDeadline] = useState(""),
    [period, setPeriod] = useState(""),
    [role, setRole] = useState("");
  const [limit, more] = useState(30);
  const [merchant, setMerchant] = useState("");
  const merchants = [...new Set(stores.map((x) => x.merchant))];
  const managers = useMemo(
    () => [
      ...new Map([...stores, ...tasks].map((x) => [x.owner, x.ownerName])),
    ],
    [tasks, stores],
  );
  const canStart =
    stores.some((x) => x.canStart) && s.resources.some((x) => x.canStart);
  const matches = (x) =>
    (!merchant || x.merchant === merchant) &&
    [
      x.code,
      x.name,
      x.merchant,
      x.title,
      x.storeName,
      x.ownerName,
      x.id,
      ...(x.slots || []).map((y) => y.issue),
    ]
      .join(" ")
      .toLowerCase()
      .includes(q.trim().toLowerCase());
  const storeView = nav === "stores",
    stats = nav === "stats";
  const canSee = tasks.filter(
    (t) =>
      matches(t) &&
      (!shop || t.store === shop) &&
      (!owner || owner === t.owner) &&
      (!period || period === t.period) &&
      (!role || t.slots.some((x) => x.role === role)) &&
      (!phase || phase === t.phase) &&
      (!deadline ||
        (deadline === "late" && !t.ended && Date.parse(t.due) < Date.now()) ||
        (deadline === "high" && t.priority === "high") ||
        (deadline === "today" &&
          new Date(t.due).toDateString() === new Date().toDateString())) &&
      (nav !== "inbox" || pending(t)) &&
      (nav !== "archive" || t.ended),
  );
  canSee.sort(
    (a, b) =>
      Boolean(a.ended) - Boolean(b.ended) ||
      (a.ended
        ? b.ended.localeCompare(a.ended)
        : Number(b.priority === "high") - Number(a.priority === "high") ||
          a.due.localeCompare(b.due)),
  );
  const current = canSee.find((t) => t.id === selected) || canSee[0];
  const counters = useMemo(() => summary(tasks), [tasks]);
  const storesById = new Map(counters.stores.map((x) => [x.id, x]));
  const rows = stores
    .filter((x) => matches(x) && (!owner || x.owner === owner))
    .map((x) => {
      const n = storesById.get(x.id);
      return [
        x.id,
        <>
          <b>{x.name}</b>
          <small>{x.code}</small>
        </>,
        x.merchant,
        x.category,
        x.ownerName,
        x.active ? "启用" : "停用",
        n?.total || 0,
        n ? n.total - n.done - n.auto : 0,
        <div className="row">
          {canManage && (
            <button onClick={() => open({ merchant: x })}>编辑</button>
          )}
          {x.canStart && canStart && (
            <button onClick={() => open({ start: true, store: x })}>
              派单
            </button>
          )}
          <button
            onClick={() => {
              go("center");
              reset();
              setShop(x.id);
              choose(null);
            }}
          >
            任务
          </button>
        </div>,
      ];
    });
  const reset = () => {
    setMerchant("");
    setShop("");
    setPhase("");
    setDeadline("");
    setOwner("");
    setQ("");
    setPeriod("");
    setRole("");
    choose(null);
    more(30);
  };
  return (
    <div className="shopCenter">
      <div className="row spread wrap">
        <h2>
          {!employee && tabs.find((x) => x[0] === nav)?.[1]}
          <small>
            {storeView
              ? new Set(rows.map((r) => r[2])).size +
                " 个商家 · " +
                rows.length +
                " 家店"
              : canSee.length + " 张任务"}
          </small>
        </h2>
        <div className="row wrap">
          {storeView && canManage && (
            <button className="dark" onClick={() => open({ merchant: {} })}>
              <Plus />
              新增商家
            </button>
          )}
          {!stats && canStart && nav !== "archive" && (
            <button className="dark" onClick={() => open({ start: true })}>
              <Plus />
              发起任务
            </button>
          )}
        </div>
      </div>
      <div className="row wrap shopFilters">
        <select
          aria-label="按商家筛选"
          value={merchant}
          onChange={(e) => {
            setMerchant(e.target.value);
            setShop("");
            choose(null);
          }}
        >
          <option value="">全部商家</option>
          {merchants.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <input
          type="search"
          aria-label="搜索商家或工单"
          placeholder="搜索商家、店铺、工单号"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {!storeView && (
          <select
            aria-label="按店铺筛选"
            value={shop}
            onChange={(e) => setShop(e.target.value)}
          >
            <option value="">所有店铺</option>
            {stores
              .filter((x) => !merchant || x.merchant === merchant)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.code} · {x.name}
                </option>
              ))}
          </select>
        )}
        <select
          aria-label="按负责人筛选"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">所有负责人</option>
          {managers.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        {!storeView && (
          <>
            <select
              aria-label="按神经元筛选"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              <option value="">所有神经元</option>
              {s.neurons.map((x) => (
                <option key={x.role} value={x.role}>
                  {x.name}
                </option>
              ))}
            </select>
            <select
              aria-label="按状态筛选"
              value={phase}
              onChange={(e) => setPhase(e.target.value)}
            >
              <option value="">所有状态</option>
              {Object.entries(titles).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select
              aria-label="按期限筛选"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
            >
              <option value="">全部期限</option>
              <option value="late">已逾期</option>
              <option value="today">今日截止</option>
              <option value="high">优先任务</option>
            </select>
            <select
              aria-label="统计日期"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            >
              <option value="">全部统计日</option>
              {[...new Set(tasks.map((x) => x.period))]
                .sort()
                .reverse()
                .map((k) => (
                  <option key={k}>{k}</option>
                ))}
            </select>
          </>
        )}
        <button onClick={reset}>重置</button>
      </div>
      {storeView ? (
        <Grid
          columns={[
            "店铺 / 编号",
            "商家",
            "品类",
            "负责人",
            "状态",
            "任务",
            "未完成",
            "操作",
          ]}
          rows={rows}
        />
      ) : stats ? (
        <Staff tasks={canSee} />
      ) : current ? (
        <div className="split">
          <div className="panel list shopList">
            {canSee.slice(0, limit).map((t) => (
              <button
                data-job={t.id}
                key={t.id}
                className={current.id === t.id ? "selected" : ""}
                onClick={() => choose(t.id)}
              >
                <div className="row spread">
                  <b>{t.storeName}</b>
                  <span className={"badge " + t.phase}>{titles[t.phase]}</span>
                </div>
                <p>{s.agency.labels[t.kind]}</p>
                <small>
                  {t.code} · {t.name} ·{" "}
                  {t.slots
                    .map((x) => x.issue)
                    .filter(Boolean)
                    .join(" / ") || "待派发"}
                </small>
                <small>
                  {t.priority === "high" ? "优先 · " : ""}
                  {t.ownerName} ·{" "}
                  {t.ended
                    ? "完成 " + moment(t.ended)
                    : "截止 " + moment(t.due)}
                </small>
              </button>
            ))}
            {canSee.length > limit && (
              <button onClick={() => more((n) => n + 30)}>再看 30 条</button>
            )}
          </div>
          <Detail {...{ s, t: current, act, busy }} />
        </div>
      ) : (
        <div className="panel empty">
          {nav === "inbox"
            ? "当前待办已处理完"
            : !stores.length
              ? "请先在商家管理中添加店铺并分配负责人。"
              : !tasks.length && !canStart
                ? "请联系管理员在「人员与神经元」中配置负责岗位，再由店铺负责人派单。"
                : "当前范围没有任务"}
        </div>
      )}
    </div>
  );
}
