// Browser-only rehearsal. The caller supplies the actor separately from the
// message. A real service must authenticate actors and serialize writes itself.
// No credentials, network calls, tool execution or actual releases live here.
export const steps = Object.freeze(
  [
    ["D00", "产品运营收集反馈", "rd_biz"],
    ["D01", "产品经理分析产品问题", "rd_pm"],
    ["G01", "确认需求", "rd_pm", ["通过", "退回"]],
    ["D02", "开发修复", "rd_dev"],
    ["D03", "独立测试", "rd_qa"],
    ["G03", "确认测试结论", "rd_qa", ["通过", "退回"]],
    ["D04", "运维构建与回滚预检", "rd_ops"],
    ["G04", "负责人批准本次发布", "rd_ops", ["批准发布", "退回", "退回开发"]],
    ["RELEASE", "记录受控发布结果", "rd_ops"],
    ["G_RELEASE", "确认线上版本", "rd_ops", ["已上线", "异常转人工"]],
    ["D05", "产品运营复验", "rd_biz"],
    ["G05", "验收与反馈", "rd_biz", ["通过", "重新分析"]],
  ].map(([code, name, role, options = []]) =>
    Object.freeze({ code, name, role, options: Object.freeze(options) }),
  ),
);

const restart = { 需求: "D00", 开发: "D02", 验收: "D03", 发布: "D04" };
const branches = {
  G01: { 退回: "D01" },
  G03: { 退回: "D02" },
  G04: { 退回: "D04", 退回开发: "D02" },
  G_RELEASE: { 异常转人工: "$manual" },
  G05: { 重新分析: "D01" },
};
const index = (code) => steps.findIndex((step) => step.code === code);
const string = (value, max = 256) =>
  typeof value === "string" &&
  value.length <= max &&
  value.trim().length > 0 &&
  !value.includes("\0");
const text = (value) => string(value, 4000);

export function createLoop({ projectId, taskId, owner }) {
  if (
    ![projectId, taskId, owner].every((value) => string(value)) ||
    owner === "simulator" ||
    steps.some(({ role }) => role === owner)
  )
    throw TypeError("请指定项目、任务和独立的人工负责人。");
  return {
    projectId,
    taskId,
    owner,
    simulation: true,
    released: false,
    version: 0,
    step: null,
    status: "idle",
    pending: null,
    requests: [],
    approvals: [],
    outbox: [],
    notices: [],
    history: [],
  };
}

function resumeAt(state, impact) {
  // A new request cannot clear an unresolved release incident.
  if (state.status === "manual") return "$manual";
  if (state.step === "G_RELEASE" && !state.pending.options.includes("已上线"))
    return state.step;
  if (state.status === "idle") return steps[0].code;
  const target = restart[impact];
  if (!state.pending || index(target) < index(state.step)) return target;
  return state.step;
}

function schedule(state, event, code, options) {
  const stage = steps[index(code)];
  const status = !stage
    ? code === "$manual"
      ? "manual"
      : "done"
    : stage.options.length
      ? "approval"
      : code === "RELEASE"
        ? "simulation"
        : "working";
  // Each handoff, including a return to the same gate in the same version,
  // has a distinct ticket. Only the latest ticket remains actionable.
  const { projectId, taskId, owner, version } = state;
  const pending = stage
    ? {
        id: encodeURIComponent(
          JSON.stringify([projectId, taskId, owner, version, code, event.id]),
        ),
        projectId,
        taskId,
        version,
        step: code,
        role: stage.role,
        name: stage.name,
        options: [...(options ?? stage.options)],
        assignee:
          status === "approval"
            ? owner
            : status === "simulation"
              ? "simulator"
              : stage.role,
      }
    : null;
  return {
    ...state,
    status,
    step: stage?.code ?? null,
    pending,
    approvals: status === "approval" ? [pending] : [],
    outbox: status === "working" ? [pending] : [],
  };
}

// Invalid, duplicate and superseded events return the original object. Only
// requests change the requirements version. All ticket changes invalidate the
// previous assignment, even when the workflow is at the same step again.
export function dispatch(state, event, actor) {
  if (
    !event ||
    typeof event !== "object" ||
    Array.isArray(event) ||
    !string(event.id) ||
    state.history.some((item) => item.id === event.id) ||
    ["projectId", "taskId", "version"].some(
      (key) => Object.hasOwn(event, key) && event[key] !== state[key],
    )
  )
    return state;
  const { id, type } = event;
  const current = state.pending;
  let next, entry, notice;
  if (type === "request") {
    if (actor !== state.owner || !text(event.text)) return state;
    const impact =
      typeof event.impact === "string" && Object.hasOwn(restart, event.impact)
        ? event.impact
        : "需求";
    const version = state.version + 1;
    entry = { id, version, impact, text: event.text.trim() };
    // A late-stage amendment cannot skip earlier work.
    const target = resumeAt(state, impact);
    next = schedule(
      { ...state, version, requests: [...state.requests, entry] },
      event,
      target,
      target === state.step ? current?.options : undefined,
    );
    notice = version === 1 ? "已记录首条要求" : "已合并补充要求，旧待办失效";
    entry = { ...entry, step: next.step };
  } else {
    if (!current || event.ticket !== current.id) return state;
    const { step, name, version, options, assignee } = current;
    const following = steps[index(step) + 1]?.code;
    if (type === "decision") {
      if (
        state.status !== "approval" ||
        actor !== state.owner ||
        !options.includes(event.decision)
      )
        return state;
      const target = branches[step][event.decision] ?? following;
      next = schedule(state, event, target);
      entry = { id, version, step, text: event.decision };
      notice = name + " · " + event.decision;
    } else if (type === "result") {
      if (
        !["working", "simulation"].includes(state.status) ||
        actor !== assignee ||
        typeof event.ok !== "boolean" ||
        !text(event.text)
      )
        return state;
      // Tests, preflight, simulated release and product verification can
      // report failure. A failed gate only offers its corrective branches.
      const gate = steps[index(following)];
      const retry = !event.ok && !gate.options.length;
      next = schedule(
        state,
        event,
        retry ? step : following,
        !event.ok && !retry ? gate.options.slice(1) : undefined,
      );
      entry = { id, version, step, ok: event.ok, text: event.text.trim() };
      notice = name + (event.ok ? " · 已收到反馈" : " · 未通过");
    } else return state;
    entry.ticket = event.ticket;
  }
  // Informational notices are never actionable, even when the next step is
  // a gate. The approval queue is the sole source of decision tickets.
  const info = {
    id,
    version: next.version,
    step: entry.step,
    text: "模拟 · " + notice,
  };
  return {
    ...next,
    history: [...state.history, { ...entry, type, actor }],
    notices: [...state.notices, info],
  };
}
