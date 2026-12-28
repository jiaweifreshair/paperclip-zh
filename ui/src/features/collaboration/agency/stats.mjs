export const titles = {
  queued: "待启动",
  ready: "排队中",
  running: "Agent 执行中",
  review: "待复核",
  decision: "待验收",
  closing: "正在归档",
  blocked: "校验拦截",
  returned: "待重做",
  accepted: "已验收",
  closed: "自动交付",
};
export function summary(tasks) {
  const byOwner = new Map(),
    byAgent = new Map(),
    byStaff = new Map(),
    byStore = new Map();
  const bucket = (map, k, v) => {
    if (!map.has(k)) map.set(k, { id: k, ...v });
    return map.get(k);
  };
  const stat = (name) => ({
    name,
    total: 0,
    done: 0,
    auto: 0,
    late: 0,
    ontime: 0,
    returned: 0,
    first: 0,
    blocked: 0,
    mins: 0,
    ms: 0,
    counts: 0,
    feedback: 0,
    adopted: 0,
    shops: new Set(),
  });
  const total = stat("合计");
  const now = Date.now();
  for (const t of tasks) {
    const events = t.trace.filter((e) => e.id !== "system");
    const mins = events.reduce((s, e) => s + e.minutes, 0);
    const changed = events.filter((e) => e.label === "退回修改");
    const approved = t.phase === "accepted";
    const active = !t.ended;
    for (const s of [
      total,
      bucket(byOwner, t.owner, stat(t.ownerName)),
      bucket(byStore, t.store, {
        ...stat(t.storeName),
        code: t.code,
        merchant: t.merchant,
      }),
    ]) {
      s.shops.add(t.store);
      s.total++;
      if (approved) {
        s.done++;
        if (t.round === 1) s.first++;
      }
      if (t.phase === "closed") s.auto++;
      if (t.trace.some((e) => e.label === "校验拦截")) s.blocked++;
      if (!active) {
        if (Date.parse(t.ended) <= Date.parse(t.due)) s.ontime++;
        s.ms += Date.parse(t.ended) - Date.parse(t.createdAt);
      } else if (now > Date.parse(t.due)) s.late++;
      if (changed.length) s.returned++;
      if (t.effect) s.feedback++;
      if (t.effect?.adopted === "yes") s.adopted++;
      s.mins += mins;
      s.counts += events.filter((e) => e.minutes > 0).length;
    }
    for (const e of events) {
      const row = bucket(byStaff, e.id, {
        name: e.actor,
        created: 0,
        review: 0,
        accept: 0,
        returned: 0,
        feedback: 0,
        mins: 0,
        count: 0,
      });
      row.mins += e.minutes;
      if (e.minutes > 0) row.count++;
      const which = {
        发起任务: "created",
        复核通过: "review",
        演练验收: "accept",
        退回修改: "returned",
        回填商家效果: "feedback",
      }[e.label];
      if (which) row[which]++;
    }
    for (const round of [...t.history, t])
      for (const s of round.slots) {
        const x = bucket(byAgent, s.agent, {
          name: s.name,
          assigned: 0,
          done: 0,
          shops: new Set(),
          ms: 0,
        });
        x.assigned++;
        x.shops.add(t.store);
        if (s.result) {
          x.done++;
          x.ms += Date.parse(s.finished) - Date.parse(s.started);
        }
      }
  }
  return {
    total,
    owners: [...byOwner.values()],
    people: [...byStaff.values()],
    agents: [...byAgent.values()],
    stores: [...byStore.values()],
  };
}
export const ratio = (n, d) =>
  d ? ((100 * n) / d).toFixed(1).replace(/\.0$/, "") + "%" : "—";
export const duration = (ms, n) =>
  !n
    ? "—"
    : ms / n < 60000
      ? Math.round(ms / n / 1000) + " 秒"
      : (ms / n / 60000).toFixed(1) + " 分";
