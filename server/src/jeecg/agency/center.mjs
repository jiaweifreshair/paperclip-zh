import { randomUUID, createHash } from "node:crypto";
import { check } from "../../services/collaboration/routing.mjs";
import { detectSensitiveLeak } from "../../../../packages/plugins/plugin-zhimai-org/src/flows/engine.ts";
import { dispatcher } from "./dispatcher.mjs";
import { measure, fields, labels } from "./quality.mjs";
const now = () => new Date().toISOString();
const roles = ["owners", "reviewers", "deciders", "partners"];
const uuid = (s) => typeof s === "string" && /^[\da-f-]{36}$/.test(s);
const done = (t) => ["accepted", "closed"].includes(t.phase);
const valid = (ok, msg) => check(ok, msg, 422);
const txt = (v, n = 50, min = 2) => {
  valid(
    typeof v === "string" &&
      v.trim().length >= min &&
      v.length <= n &&
      !/[\u0000-\u001f]/.test(v) &&
      !detectSensitiveLeak(v),
    "请填写有效的脱敏内容，至少 " + min + " 个字",
  );
  return v.trim();
};
const isDay = (v) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const stamp = (d, label, note, minutes = 0) => ({
  at: now(),
  id: d?.me.id || "system",
  actor: d?.me.name || "系统",
  label,
  note,
  minutes,
});
export function createCenter({ ledger: db, workspace: co, pc, rule }) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS agency_v1 (company TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(company,kind,id))",
  );
  const get = (kind, id) =>
    JSON.parse(
      db
        .prepare(
          "SELECT body FROM agency_v1 WHERE company=? AND kind=? AND id=?",
        )
        .get(co, kind, id)?.body || "null",
    );
  const all = (kind) =>
    db
      .prepare(
        "SELECT body FROM agency_v1 WHERE company=? AND kind=? ORDER BY rowid DESC",
      )
      .all(co, kind)
      .map((row) => JSON.parse(row.body));
  const save = (kind, obj) => {
    const old = obj.rev;
    const data = JSON.stringify({ ...obj, rev: old + 1 });
    const wrote =
      old === 0
        ? db
            .prepare("INSERT OR IGNORE INTO agency_v1 VALUES(?,?,?,1,?)")
            .run(co, kind, obj.id, data)
        : db
            .prepare(
              "UPDATE agency_v1 SET rev=rev+1,body=? WHERE company=? AND kind=? AND id=? AND rev=?",
            )
            .run(data, co, kind, obj.id, old);
    check(wrote.changes === 1, "资料已更新，请刷新后重试", 409);
    obj.rev++;
  };
  const write = (t, label, note, d, minutes) => {
    if (label)
      t.trace.push({ ...stamp(d, label, note, minutes), round: t.round });
    save("job", t);
  };
  const read = (id) => get("job", id);
  const list = () => all("job");
  const work = dispatcher({ pc, workspace: co, read, list, write, rule });
  work.kick();
  const member = (d, id) => d.people.some((p) => p.id === id);
  const permitted = (t, d, k) => {
    const p = rule(t.scene).policy;
    return !!p?.[k]?.includes(d.me.id) && t.policy[k].includes(d.me.id);
  };
  function commands(t, d) {
    const owner = permitted(t, d, "owners");
    if (done(t)) return owner ? ["effect"] : [];
    if (t.phase === "blocked") return owner ? ["retry"] : [];
    if (t.phase === "queued" || t.phase === "returned")
      return owner ? ["run"] : [];
    if (t.phase === "review" && permitted(t, d, "reviewers"))
      return [t.policy.mode === "review" ? "accept" : "review", "return"];
    if (
      t.phase === "decision" &&
      (t.policy.mode === "manual" ? owner : permitted(t, d, "deciders"))
    )
      return ["accept", "return"];
    return [];
  }
  function view(d, resources) {
    const stores = all("store");
    const tasks = list()
      .filter((t) => d.admin || roles.some((k) => permitted(t, d, k)))
      .map((t) => {
        const actions = commands(t, d);
        const waiting =
          t.phase === "review"
            ? "reviewers"
            : t.phase === "decision" && t.policy.mode !== "manual"
              ? "deciders"
              : "owners";
        const active = rule(t.scene).policy;
        const canTransfer =
          d.admin &&
          [
            "review",
            "decision",
            "returned",
            "queued",
            "blocked",
            "ready",
          ].includes(t.phase);
        const candidates =
          canTransfer && active
            ? active[waiting].filter(
                (id) =>
                  member(d, id) &&
                  !t.policy[waiting].includes(id) &&
                  !roles.some(
                    (k) => k !== waiting && t.policy[k].includes(id),
                  ) &&
                  (waiting !== "owners" || get("store", t.store)?.owner === id),
              )
            : [];
        const { policy, ...visible } = t;
        return {
          ...visible,
          mode: policy.mode,
          actions,
          candidates,
          waiting,
          ownerName:
            d.people.find((p) => p.id === t.owner)?.name || t.ownerName,
        };
      });
    const seen = new Set(tasks.map((t) => t.store));
    const allowed = stores
      .filter((x) => d.admin || x.owner === d.me.id || seen.has(x.id))
      .map((x) => ({
        id: x.id,
        name: x.name,
        merchant: x.merchant,
        code: x.code,
        owner: x.owner,
        rev: x.rev,
        category: x.category,
        active: x.active,
        ownerName:
          d.people.find((p) => p.id === x.owner)?.name ||
          (d.admin
            ? "已停用"
            : tasks.find((t) => t.store === x.id && t.owner === x.owner)
                ?.ownerName || "店铺负责人"),
        canStart: x.active && x.owner === d.me.id,
      }));
    return { stores: allowed, tasks, fields, labels, canManage: d.admin };
  }
  function batch(d, b, catalog) {
    const owner = d.me.id;
    const { resources, neurons } = catalog;
    valid(
      Array.isArray(b.items) && b.items.length >= 1 && b.items.length <= 30,
      "一次可创建 1 到 30 张独立任务",
    );
    const seen = new Set();
    const proposed = b.items.map((item) => {
      valid(
        item && uuid(item.store) && typeof item.scene === "string",
        "请选择单一商家与岗位",
      );
      const store = get("store", item.store);
      check(store?.active && store.owner === owner, "仅当前店铺负责人可发起");
      check(store.rev === item.storeRev, "店铺已变更，请刷新", 409);
      const r = resources.find((x) => x.scene === item.scene);
      const a = rule(item.scene),
        p = a.policy;
      check(r?.active && p?.owners.includes(owner), "未获得该岗位的派单权限");
      check(
        (r.version || "unit") === a.version && item.rev === a.rev,
        "协作分工已经更新，请刷新",
        409,
      );
      const policy = { ...p, owners: [owner] };
      check(
        // Jeecg returns only the signed-in employee for a non-admin. Other
        // actors come only from the admin-validated policy, never the request.
        // They are checked live against Jeecg when they take an action.
        member(d, owner) &&
          (!d.admin ||
            roles.every((k) => policy[k].every((id) => member(d, id)))),
        "分工包含已停用的成员，请重新配置",
        409,
      );
      const selected = item.roles ?? r.memberRoles;
      valid(
        Array.isArray(selected) &&
          new Set(selected).size === selected.length &&
          selected.includes(r.leadRole) &&
          selected.every((k) => r.memberRoles.includes(k)) &&
          (!r.version || selected.length >= 2),
        "神经节至少选择两个岗位且包含主岗",
      );
      const slots = selected.map((k) => neurons.find((n) => n.role === k));
      check(
        slots.every((s) => s?.agent) &&
          new Set(slots.map((s) => s.agent)).size === slots.length,
        "部分岗位不可用",
        409,
      );
      const { kind, values } = item;
      const { formula } = measure(kind, values);
      const period = txt(item.period, 28);
      valid(isDay(period), "请填写有效的统计日期");
      const due = new Date(item.due);
      valid(
        Number.isFinite(due.getTime()) && due.getTime() > Date.now(),
        "截止时间应晚于当前时间",
      );
      valid(["medium", "high"].includes(item.priority), "请选择优先级");
      valid(
        !["goal", "title", "shops", "metrics", "instructions"].some(
          (k) => k in item,
        ),
        "每单按选定指标核算，请分开创建不同目标",
      );
      const unique = [item.store, kind, period].join("|");
      valid(!seen.has(unique), "同一批次存在重复店铺和指标");
      seen.add(unique);
      const id = randomUUID();
      return {
        id,
        rev: 0,
        createdAt: now(),
        round: 1,
        store: store.id,
        merchant: store.merchant,
        storeName: store.name,
        code: store.code,
        owner,
        ownerName: d.me.name,
        kind,
        values,
        formula,
        period,
        due: due.toISOString(),
        priority: item.priority,
        scene: r.scene,
        name: r.name,
        version: a.version,
        policy,
        title: store.name + " · " + labels[kind],
        slots,
        phase: p.mode === "manual" ? "queued" : "ready",
        trace: [],
        history: [],
      };
    });
    for (const t of proposed)
      write(t, "发起任务", t.period + " · " + t.title, d);
    return { id: proposed[0].id, ids: proposed.map((t) => t.id) };
  }
  function store(d, b) {
    check(d.admin);
    valid(
      Array.isArray(b.items) && b.items.length && b.items.length <= 50,
      "请选择要更新的商家",
    );
    const ids = [];
    const stores = all("store"),
      tasks = list();
    for (const x of b.items) {
      const prior = x.id && get("store", x.id);
      check(!x.id || prior?.rev === x.rev, "店铺信息已变更，请刷新", 409);
      const code = txt(x.code, 24).toUpperCase();
      valid(
        /^[A-Z0-9][A-Z0-9_-]+$/.test(code),
        "店铺编号仅用字母、数字、下划线或短横",
      );
      const name = txt(x.name),
        merchant = txt(x.merchant),
        category = txt(x.category, 30, 1);
      valid(
        !stores.some(
          (s) =>
            s.id !== x.id &&
            (s.code === code || (s.name === name && s.merchant === merchant)),
        ),
        "店铺编号或商家店铺重复",
      );
      valid(member(d, x.owner), "请选择在职负责人");
      const active = x.active !== false;
      if (prior && (!active || prior.owner !== x.owner)) {
        check(
          !tasks.some((t) => t.store === x.id && !done(t)),
          "有未结束的任务，请先处理完再变更店铺负责人或停用",
          409,
        );
      }
      const s = {
        id: prior?.id || randomUUID(),
        rev: prior?.rev || 0,
        merchant,
        code,
        name,
        category,
        active,
        owner: x.owner,
        trace: prior?.trace || [],
      };
      s.trace.push(
        stamp(
          d,
          !prior ? "新增商家" : active ? "更新商家" : "停用商家",
          code + " · " + name + " · " + x.owner,
        ),
      );
      save("store", s);
      ids.push(s.id);
      stores.push(s);
    }
    return { stores: ids };
  }
  function process(d, b) {
    const t = read(b.id);
    check(
      t && t.rev === b.rev && !work.busy.has(t.id),
      "任务已更新，请刷新",
      409,
    );
    const action = b.action;
    const v = view(d).tasks.find((u) => u.id === b.id);
    check(
      v &&
        (v.actions.includes(action) ||
          (action === "handover" && v.candidates.includes(b.person))),
      "当前身份没有这个待办",
    );
    const minutes = b.minutes ?? 0;
    valid(
      Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440,
      "请按分钟填写人工耗时",
    );
    const note = txt(
      b.note,
      300,
      action === "run" && t.phase === "queued" ? 2 : 5,
    );
    let label;
    if (action === "effect") {
      const after = measure(t.kind, b.values);
      valid(["yes", "no", "testing"].includes(b.adopted), "请选择是否采纳");
      const period = txt(b.period, 28);
      valid(
        isDay(period) && period > t.period,
        "请填写晚于任务统计日的有效观察日期",
      );
      t.effect = {
        values: b.values,
        adopted: b.adopted,
        period,
        summary: after.summary,
        note,
        at: now(),
        delta: after.expected.map(
          (x, i) => x - measure(t.kind, t.values).expected[i],
        ),
      };
      label = "回填商家效果";
    } else if (action === "handover") {
      t.policy[v.waiting] = [b.person];
      label = "移交给" + d.people.find((p) => p.id === b.person).name;
      if (v.waiting === "owners") {
        t.owner = b.person;
        t.ownerName = d.people.find((p) => p.id === b.person).name;
      }
    } else if (action === "retry") {
      if (t.canResume) {
        t.resumeRequested = true;
        t.canResume = false;
      }
      t.phase = t.retryPhase || "running";
      t.nextAt = 0;
      t.errors = 0;
      t.error = "";
      label = "重新核验";
    } else if (action === "return") {
      t.phase = "returned";
      t.request = note;
      label = "退回修改";
    } else if (action === "run") {
      if (t.phase === "returned") {
        measure(t.kind, b.values);
        t.history.push({
          round: t.round,
          slots: t.slots,
          summary: t.summary,
          values: t.values,
        });
        t.slots = t.slots.map(({ agent, role, name, issueId, issue }) => ({
          agent,
          role,
          name,
          previous: issueId,
          issue,
        }));
        t.round++;
        t.values = b.values;
        t.verifiedAt = null;
        t.summary = null;
      }
      t.phase = "ready";
      t.nextAt = 0;
      label = t.round === 1 ? "启动执行" : "重做提交";
    } else {
      check(
        t.verifiedAt && t.slots.every((s) => s.result),
        "岗位结果未通过校验",
        409,
      );
      t.phase = action === "review" ? "decision" : "closing";
      label = action === "review" ? "复核通过" : "演练验收";
    }
    write(t, label, note, d, minutes);
    return { id: t.id, phase: t.phase };
  }
  function perform(op, d, b, catalog) {
    check(uuid(b.requestId), "请使用有效的提交编号", 422);
    const manifest = createHash("sha256")
      .update(JSON.stringify([op, d.me.id, b]))
      .digest("hex");
    const prior = get("submit", b.requestId);
    if (prior) {
      check(prior.hash === manifest, "提交内容已改变，请刷新", 409);
      return prior.result;
    }
    db.exec("BEGIN IMMEDIATE");
    let result;
    try {
      result =
        op === "merchant"
          ? store(d, b)
          : op === "dispatch"
            ? batch(d, b, catalog)
            : process(d, b);
      save("submit", { id: b.requestId, rev: 0, hash: manifest, result });
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    work.kick();
    return result;
  }
  return { view, perform };
}
