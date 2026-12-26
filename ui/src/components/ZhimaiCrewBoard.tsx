import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { ArrowDown, ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronRight, History, Pause, Play, RefreshCw, RotateCcw, Square, Workflow } from "lucide-react";
import type { CompactIssue } from "@paperclipai/shared";
import { useZhimaiWork } from "../context/ZhimaiSeats";
import { Link } from "../lib/router";
import { agentUrl } from "../lib/utils";
import { caseStatus, currentHandoff, describeSeats, type Colleague, type SceneRecord, type TrailStep } from "../lib/zhimai-work";
import { AgentAvatar } from "./AgentAvatar";
import team from "./zhimai-crew/team.svg?no-inline";
import "./zhimai-crew/board.css";

const clock = (iso: string) => new Date(iso).toLocaleTimeString("zh-CN", { hour12: false });
const date = (iso: string) => new Date(iso).toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
const short = (id: string) => id.slice(-5);
const title = (record: SceneRecord) => record.plan.name + (record.item.preflight ? " · 资料会审" : " · 正式流程");
type Board = NonNullable<ReturnType<typeof useZhimaiWork>>;

function ReceiptLine({ step, index, active, selected }: { step: TrailStep; index: number; active: boolean; selected?: string }) {
  const name = step.step.roleName;
  const info = (
    <>
      <span className="zm-receipt-code">{step.code}</span>
      <span className="zm-receipt-who">{name}</span>
      <span className="zm-receipt-what">{step.step.name}</span>
      <time dateTime={step.at}>{clock(step.at)}</time>
      {step.runId && <ChevronRight aria-hidden size={13} />}
    </>
  );
  return (
    <li data-highlight={active || selected === step.agentId} data-transfer={!!step.from} data-receipt={step.runId} data-incoming={step.from && step.incoming}>
      <span className="zm-trail-node" aria-hidden>{step.from ? <ArrowDown size={13} /> : index === 0 ? <Play size={10} /> : <Check size={11} />}</span>
      {step.runId ? (
        <Link to={`/agents/${step.agentId}/runs/${step.runId}`} className="zm-row-link"
          title={[step.from && `${step.from.roleName} → ${name}`, step.step.name, "查看运行记录"].filter(Boolean).join(" · ")}>
          {step.from && <span className="sr-only">{step.from.roleName}交给</span>}{info}
        </Link>
      ) : <div className="zm-row-link">{info}</div>}
    </li>
  );
}

function Trail({ record, selected, still, onReplay }: {
  record: SceneRecord; selected?: string; still: boolean; onReplay?: (id?: string) => void;
}) {
  const [position, seek] = useState<number | null>(null);
  const { trail, item } = record;
  const count = trail.filter(s => s.from).length;
  const playing = position !== null;
  const focus = playing ? trail[position] : undefined;
  useEffect(() => {
    if (position === null) return;
    if (still || !focus) { seek(null); return; }
    onReplay?.(focus.agentId);
    const timer = window.setTimeout(() => seek(position + 1 < trail.length ? position + 1 : null), 1300);
    return () => { window.clearTimeout(timer); onReplay?.(); };
  }, [position, trail.length, focus?.agentId, still, onReplay]);
  return (
    <>
      <div className="zm-trail-meta">
        <span>{date(item.updated)} · {count ? `${count} 次交接` : caseStatus(item)} · {clock(item.updated)}</span>
        {count > 0 && item.state !== "processing" && !still && (
          <button type="button" onClick={() => seek(playing ? null : 0)}>
            {playing ? <Square size={12} /> : <RotateCcw size={13} />}{playing ? "停止回放" : "回放交接"}
          </button>
        )}
      </div>
      {focus && <p className="zm-replaying" role="status">历史回放 · {focus.from ? focus.from.roleName + " → " : ""}{focus.step.roleName} · {clock(focus.at)}</p>}
      {trail.length > 0 ? (
        <ol className="zm-receipts" aria-label={title(record) + "运行记录"}>
          {trail.map((s, i) => <ReceiptLine key={s.runId ?? i} step={s} index={i} active={position === i} selected={playing ? undefined : selected} />)}
        </ol>
      ) : <p className="zm-no-data">{item.state === "processing" ? "等待首个神经元提交回执" : "暂时没有可查看的运行记录"}</p>}
    </>
  );
}

function chooseRecord(records: SceneRecord[], scene?: string) {
  const candidates = scene ? records.filter(r => r.item.scene === scene) : records;
  return candidates.find(r => r.item.preflight && r.trail.some(step => step.from)) ??
    candidates.find(r => r.trail.length) ?? candidates[0];
}

function LiveTransfer({ record }: { record: SceneRecord }) {
  const { current, item } = record;
  if (!current || !item.activeRunId) return null;
  const from = currentHandoff(record);
  return (
    <Link className="zm-in-flight" data-live-run={item.activeRunId} data-receiving={from && item.activeIncoming}
      to={`/agents/${current.agentId}/runs/${item.activeRunId}`} title="查看当前运行">
      <span className="zm-live-pair">
        {from && <>
          <AgentAvatar agent={{ id: from.agentId, name: from.roleName }} size={24} />
          {from.roleName}<ArrowRight size={16} aria-label="交给" />
        </>}
        <AgentAvatar agent={{ id: current.agentId, name: current.roleName }} size={24} />
        {current.roleName}
        <span>{from ? "已接收" : "执行中"}</span>
      </span>
      <span>{current.code} {current.name}<ArrowUpRight size={13} /></span>
    </Link>
  );
}

function HistoryPane({ board, person, still, onReplay, reset }: {
  board: Board; person?: Colleague; still: boolean; onReplay: (id?: string) => void; reset: () => void;
}) {
  const { records, unavailable, pending } = board;
  const [picked, pick] = useState("");
  const scene = person?.record?.item.scene ?? person?.last?.record.item.scene;
  const choices = person ? records.filter(r => r.current?.agentId === person.agentId ||
    r.trail.some(s => s.agentId === person.agentId)) : records;
  const active = board.connected ? choices.filter(r => r.item.activeRunId && r.item.state === "processing") : [];
  const record = choices.find(r => r.item.id === picked) ?? active[0] ??
    choices.find(r => r.item.state === "processing") ?? chooseRecord(choices, scene);
  const relevant = records.filter(r => r.item.scene === record?.item.scene);
  const ongoing = relevant.find(r => !r.item.preflight && r.item.state !== "done");
  return (
    <section className="zm-history" aria-label="协作记录" data-case={record?.item.id}>
      <div className="zm-history-heading">
        <h3><History size={16} />协作动态</h3>
        {picked && active.length > 0 && <button className="zm-clear" onClick={() => pick("")}>跟随执行</button>}
        {person && <button className="zm-clear" onClick={reset}>查看全部</button>}
      </div>
      {person && <div className="zm-seat-summary">
        <Link to={agentUrl(person.agent)}>{person.roleName}<ArrowUpRight size={14} /></Link>
        <span>{person.status}</span>
        {person.issue && <Link to={"/issues/" + (person.issue.identifier ?? person.issue.id)}>{person.issue.identifier ?? "任务详情"}</Link>}
        {person.run && <Link to={`/agents/${person.agentId}/runs/${person.run.id}`}>查看运行</Link>}
      </div>}
      {unavailable || !record ? (
        <p className="zm-no-data" role="status">{pending ? "正在核对运行记录" : unavailable ? "暂时无法读取回执，请刷新重试。" : "暂无可查看的交接记录。"}</p>
      ) : <>
        <label className="zm-trail-select">
          <select aria-label="选择流程记录" value={record.item.id} onChange={e => pick(e.target.value)}>
            {choices.map(r =>
              <option value={r.item.id} key={r.item.id}>{r.item.state === "processing" ? "进行中 · " : ""}{title(r)} · #{short(r.item.id)}</option>)}
          </select>
          <ChevronDown aria-hidden size={15} />
        </label>
        {record.item.state === "processing" && (
          <div className="zm-live-slot" aria-live="polite">
            {active.includes(record) && record.current ? <LiveTransfer record={record} /> : (
              <span className="zm-waiting">{board.connected ? "正在核对神经元运行状态" : "等待重新连接"}</span>
            )}
          </div>
        )}
        <Trail key={record.item.id} record={record} still={still || !!active.length} selected={person?.agentId} onReplay={onReplay} />
        <Link className="zm-plan-link" to={"/business-flows?scene=" + encodeURIComponent(record.item.scene)}>
          <Workflow size={15} />
          <span>{ongoing ? "正式流程 · " + ongoing.current?.code + " " + caseStatus(ongoing.item) : "查看流程配置"}</span>
          <ArrowUpRight size={14} />
        </Link>
      </>}
    </section>
  );
}

function useMotionPreference() {
  const [paused, setPaused] = useState(() => {
    try { return localStorage.getItem("zhimai.crew.motion") === "off"; } catch { return false; }
  });
  const [reduced, reduce] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => reduce(media?.matches ?? false);
    media?.addEventListener("change", update);
    return () => media?.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.crewMotion = paused ? "off" : "on";
  }, [paused]);
  return { still: paused || reduced, reduced, toggle: () => {
    try { localStorage.setItem("zhimai.crew.motion", paused ? "on" : "off"); } catch { /* session only */ }
    setPaused(!paused);
  } };
}

function Crew({ board, issues }: { board: Board; issues: CompactIssue[] }) {
  const members = useMemo(() => describeSeats(board.seats, board.records, issues, board.connected), [board.seats, board.records, issues, board.connected]);
  const [chosen, choose] = useState<string>();
  const [replaying, replay] = useState<string>();
  const [filter, setFilter] = useState("all");
  const { still, reduced, toggle } = useMotionPreference();
  const running = members.filter(m => m.working);
  const pending = members.filter(m => m.waiting || m.status === "执行异常");
  const filtered = filter === "all" ? members : filter === "running" ? running : pending;
  const selected = filtered.find(m => m.agentId === chosen);
  const updating = board.refreshing;
  return (
    <section className="zm-work" aria-label="AI神经元值守" data-crew-motion={still ? "off" : "on"}>
      <header className="zm-crew-header">
        <h2>AI神经元值守</h2>
        <span className="zm-synced" data-online={board.connected && !!board.asOf}>
          {board.unavailable ? "记录暂不可用" : board.pending ? "同步中" : (board.connected ? "已同步 " : "最近同步 ") + (board.asOf ? clock(board.asOf) : "—")}
        </span>
        <div className="zm-crew-actions">
          {!reduced && <button type="button" title={still ? "开启动效" : "暂停动效"} aria-label={still ? "开启动效" : "暂停动效"} onClick={toggle}>
            {still ? <Play size={15} /> : <Pause size={15} />}</button>}
          <button type="button" title="刷新协作记录" aria-label="刷新协作记录" disabled={updating} onClick={board.refresh}>
            <RefreshCw className={updating && !still ? "motion-safe:animate-spin" : ""} size={15} /></button>
          <Link to="/dashboard/live" title="运行记录"><History size={15} /><span>运行记录</span></Link>
          <Link to="/business-flows?tab=ganglions"><img src={team} alt="" className="size-5 shrink-0" />神经节</Link>
          <Link to="/business-flows"><Workflow size={15} />业务流程</Link>
        </div>
      </header>
      <div className="zm-crew-panel">
        <div className="zm-roster">
          <div className="zm-seat-filter" role="group" aria-label="AI神经元状态">
            {([["all", "全部", members], ["running", "执行中", running], ["waiting", "待跟进", pending]] as const).map(([id, name, set]) => {
              const active = id === filter;
              return (
                <button key={id} type="button" aria-pressed={active} onClick={() => { setFilter(id); choose(undefined); }}>
                  {active && (
                    <motion.span
                      layoutId="zm-crew-filter-pill"
                      className="zm-seat-filter-pill"
                      transition={still ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 32, mass: 0.7 }}
                    />
                  )}
                  {name} <span>{id === "waiting" && (board.unavailable || board.pending) ? "—" : set.length}</span>
                </button>
              );
            })}
          </div>
          <div className="zm-seats">
            {filtered.map((m, idx) => <motion.button type="button" className="zm-person" key={m.agentId}
              data-role={m.role} data-busy={m.working} data-waiting={m.waiting} data-highlight={replaying === m.agentId}
              aria-pressed={m === selected} onClick={() => choose(m === selected ? undefined : m.agentId)}
              title={m.agent.name + " · " + m.status + " · " + m.detail}
              initial={still ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={still ? { duration: 0 } : { duration: 0.22, delay: Math.min(idx * 0.025, 0.18), ease: [0.22, 1, 0.36, 1] }}
            >
              <AgentAvatar agent={m.agent} size={64} motion={still ? "still" : "auto"}/>
              <span className="zm-person-copy">
                <strong>{m.roleName}</strong>
                <span className="zm-state">{m.status}</span>
                <span className="zm-now">{m.detail}</span>
              </span>
            </motion.button>)}
          </div>
          {!filtered.length && <p className="zm-no-data">{filter === "running" ? "当前没有正在执行的神经元" : board.unavailable ? "协作记录暂不可用" : "当前没有待跟进的神经元"}</p>}
        </div>
        <HistoryPane key={selected?.agentId ?? "all"} person={selected} board={board} onReplay={replay} still={still} reset={() => choose(undefined)} />
      </div>
    </section>
  );
}

export function ZhimaiCrewBoard({ companyId, issues }: { companyId: string; issues?: CompactIssue[] }) {
  const board = useZhimaiWork();
  if (board?.id !== companyId || !board.seats.length) return null;
  return <Crew board={board} key={board.id} issues={issues ?? []} />;
}

export function ProcedureActivity({ scene }: { scene: string }) {
  const board = useZhimaiWork();
  if (!board) return null;
  const records = board.records.filter(r => r.item.scene === scene);
  const check = records.find(r => r.item.preflight && r.item.state === "done");
  return (
    <section className="zm-case-list" aria-label="实际执行记录">
      <h3><History size={16} />实际执行记录</h3>
      {!records.length && <p className="zm-no-data">{board.pending ? "正在读取" : board.unavailable ? "回执暂不可用" : "暂无可查看的记录"}</p>}
      {records.filter(r => r !== check).map(({ item, current }) =>
        <p key={item.id} className="zm-step-state"><span>{item.preflight ? "资料会审" : "正式流程"} · #{short(item.id)}</span>
          <span>{current && current.roleName + " · " + current.code} {caseStatus(item)}</span>
        </p>)}
      {board.connected && records.filter(r => r.item.activeRunId).map(r => <LiveTransfer key={r.item.id} record={r} />)}
      {check && <details><summary>最近资料会审 · {check.trail.filter(s => s.from).length} 次交接</summary>
        <Trail record={check} still />
      </details>}
    </section>
  );
}
