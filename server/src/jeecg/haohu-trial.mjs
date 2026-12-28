// Solely for the local 733 rehearsal. No generic proxy, no impersonated board
// credentials, no granting cloud memberships to simulated directory users.
import express from "express";
import { createCenter } from "./agency/center.mjs";
import { registerDeviceLogin } from "./device-login.mjs";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { join } from "node:path";
import {
  check,
  UserError,
  policyFor,
} from "../services/collaboration/routing.mjs";
import { detectSensitiveLeak } from "../../../packages/plugins/plugin-zhimai-org/src/flows/engine.ts";

process.umask(0o077);
if (!process.env.ZM_TRIAL_HOME) throw Error("需要本机演练存储目录");
const home = process.env.ZM_TRIAL_HOME;
const workspace = "f0de733f-ffaa-413a-8556-f9c07a817c71";
const scene = "gang_30ea844904ac45c48b017acfa2187e07";
const tenant = 733,
  org = "皓湖 · 协同演练",
  administrator = "member733A";
const board = "http://127.0.0.1:43129",
  directory = "http://127.0.0.1:46376";
const jeecg = "http://127.0.0.1:46374/jeecg-boot";
const ledger = new DatabaseSync(join(home, "collaboration-733.sqlite"));
ledger.exec(`
  PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS rules(scene TEXT PRIMARY KEY, version TEXT NOT NULL, policy TEXT NOT NULL, rev INTEGER NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS exercises(company TEXT PRIMARY KEY, request TEXT NOT NULL UNIQUE, creator TEXT NOT NULL, scene TEXT NOT NULL, snapshot TEXT NOT NULL, caseid TEXT UNIQUE, value TEXT, rev INTEGER NOT NULL);
`);
const now = () => new Date().toISOString();
const app = express();
app.disable("x-powered-by");
const sessions = new Map();
function assertAdmin(d) {
  check(
    d.admin === true && d.me.id === administrator,
    "仅皓湖协同管理员可操作",
  );
}
const expire = () => {
  for (const [k, s] of sessions) if (s.until < Date.now()) sessions.delete(k);
};
setInterval(expire, 60000).unref();

async function auth(path, token, body) {
  const r = await fetch(jeecg + path, {
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Id": "733",
      ...(token ? { "X-Access-Token": token } : {}),
    },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  const j = await r.json();
  check(r.ok && j.success && j.result, "请重新登录皓湖组织", 401);
  return j.result;
}
async function identity(token) {
  const d = await auth("/zhimai/directory", token);
  check(
    d.tenant === tenant &&
      d.organization === org &&
      d.me?.id &&
      d.people.some((p) => p.id === d.me.id),
    "未匹配皓湖组织",
    401,
  );
  return d;
}
async function pc(path, b, method = b ? "POST" : "GET") {
  if (method === "PATCH") check(/^issues\/[0-9a-f-]{36}$/.test(path));
  const r = await fetch(board + "/api/" + path, {
    headers: { origin: board, "content-type": "application/json" },
    method,
    body: b ? JSON.stringify(b) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(70000),
  });
  check(r.ok, "皓湖工作区暂不可用，请检查云端连接", 503);
  return r.json();
}
async function plugin(key, params = {}) {
  const area = key === "flow-start" ? "actions" : "data";
  const j = await pc("plugins/zhimai.plugin-org/" + area + "/" + key, {
    companyId: workspace,
    params,
  });
  check(j.data, "工作区没有返回案卷", 503);
  return j.data;
}
let snapshot, loading;
async function catalog(force = false) {
  if (!force && snapshot?.until > Date.now()) return snapshot;
  if (loading) return loading;
  loading = (async () => {
    const companies = await pc("companies");
    check(
      companies.length === 1 &&
        companies[0].id === workspace &&
        companies[0].issuePrefix === "CMP" &&
        companies[0].name.includes("皓湖云端"),
      "工作区不匹配",
      409,
    );
    const [gov, flows] = await Promise.all([
      plugin("governance"),
      plugin("flows"),
    ]);
    const neurons = gov.identities
      .filter(
        (n) => n.agentId && n.status === "active" && n.ownedByCompany !== false,
      )
      .map((n) => ({ role: n.roleKey, name: n.displayName, agent: n.agentId }));
    const resources = flows.definitions
      .filter((d) => d.ganglion)
      .map((d) => ({
        scene: d.scene,
        name: d.name,
        version: d.version,
        groupRev: d.rev,
        ...d.ganglion,
        active:
          d.enabled &&
          d.ganglion.memberRoles.every((k) =>
            neurons.some((n) => n.role === k),
          ),
      }));
    resources.push(
      ...neurons.map((n) => ({
        scene: "unit_" + n.role,
        leadRole: n.role,
        memberRoles: [n.role],
        name: n.name,
        active: true,
      })),
    );
    check(
      resources.some(
        (r) =>
          r.scene === scene &&
          r.leadRole === "ops" &&
          r.name === "皓湖经营复盘",
      ),
      "未找到当前神经节",
    );
    return (snapshot = { neurons, resources, until: Date.now() + 30000 });
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}
const keys = ["owners", "reviewers", "deciders", "partners"];
const roles = (p, id) => keys.filter((k) => p?.[k]?.includes(id));
function rule(key) {
  const r = ledger.prepare("SELECT * FROM rules WHERE scene=?").get(key);
  return r ? { ...r, policy: JSON.parse(r.policy) } : { rev: 0 };
}
const entry = () =>
  ledger.prepare("SELECT * FROM exercises WHERE company=?").get(workspace);
const event = (d, label, note) => ({
  actor: d.me.name,
  id: d.me.id,
  label,
  at: now(),
  round: 1,
  note,
});
function update(t, rev) {
  t.rev = rev + 1;
  const wrote = ledger
    .prepare(
      "UPDATE exercises SET value=?,caseid=?,rev=rev+1 WHERE company=? AND rev=?",
    )
    .run(JSON.stringify(t), t.id, workspace, rev);
  check(wrote.changes === 1, "状态已更新，请刷新", 409);
  return t;
}
const nextKey = (t) =>
  t.phase === "review"
    ? "reviewers"
    : t.phase === "decision"
      ? "deciders"
      : null;
function permitted(t, p, id) {
  if (
    t.phase === "rehearsed" &&
    t.participants.owners.includes(id) &&
    p?.owners.includes(id) &&
    t.round === 1
  )
    return ["recheck"];
  const k = nextKey(t);
  return k && t.participants[k].includes(id) && p?.[k]?.includes(id)
    ? [k === "reviewers" ? "review" : "accept"]
    : [];
}
function configure(d, r, b) {
  assertAdmin(d);
  check(
    r?.active && !b.group && (!r.version || r.groupRev === b.groupRev),
    "请先在原神经节管理页配置岗位",
    409,
  );
  const policy = policyFor(b.policy, (_, id) =>
    d.people.some((person) => person.id === id),
  );
  const assigned = [...policy.owners, ...policy.reviewers, ...policy.deciders];
  check(
    (policy.mode !== "decision" || policy.reviewers.length > 0) &&
      new Set(assigned).size === assigned.length,
    "各职责不能兼任，人工决策还需指定复核人",
    422,
  );
  check(rule(r.scene).rev === b.rev, "分工已更新，请刷新", 409);
  const current = entry();
  if (
    current?.scene === r.scene &&
    (!current.value ||
      !["rehearsed", "accepted"].includes(JSON.parse(current.value).phase))
  )
    check(false, "演练进行中，本轮分工已锁定", 409);
  ledger
    .prepare(
      `INSERT INTO rules(scene,version,policy,rev,actor,at) VALUES(?,?,?,?,?,?)
     ON CONFLICT(scene) DO UPDATE SET policy=excluded.policy,rev=excluded.rev,version=excluded.version,actor=excluded.actor,at=excluded.at`,
    )
    .run(
      r.scene,
      r.version || "unit",
      JSON.stringify(policy),
      b.rev + 1,
      d.me.id,
      now(),
    );
  return { ok: true };
}
let polling,
  lastProbe = 0;
async function syncCase() {
  const row = entry();
  if (!row?.value || Date.now() - lastProbe < 4500) return;
  const task = JSON.parse(row.value);
  if (!["running", "rehearsed"].includes(task.phase)) return;
  lastProbe = Date.now();
  const detail = await plugin("flow-detail", { caseId: task.id });
  const c = detail.case;
  check(
    c.id === task.id && c.companyId === workspace && c.scene === scene,
    "案卷已变更",
    409,
  );
  let change = false;
  if (!task.issue && c.linkedIssueId) {
    const issue = await pc("issues/" + c.linkedIssueId);
    check(
      issue.companyId === workspace &&
        issue.id === c.linkedIssueId &&
        /^CMP-\d+$/.test(issue.identifier),
      "工单未匹配",
    );
    task.issue = issue.identifier;
    task.issueId = issue.id;
    task.trace.push({
      actor: "Paperclip",
      at: now(),
      round: 1,
      label: "关联工单",
      note: issue.identifier + " · " + task.name,
    });
    change = true;
  }
  if (
    c.state === "done" &&
    task.phase === "running" &&
    !c.manualTransfer &&
    task.issue
  ) {
    const log = detail.steps.findLast((step) => step.kind === "draft");
    const result = log?.sanitizedSummary?.trim();
    check(
      result && log.roleKey === "ops" && !detectSensitiveLeak(result),
      "等待本次交付摘要",
      409,
    );
    const { neurons } = await catalog();
    const children = await pc(
      "companies/" + workspace + "/issues?parentId=" + task.issueId,
    );
    for (const child of children.filter(
      (i) =>
        i.companyId === workspace &&
        i.parentId === task.issueId &&
        i.status === "done",
    )) {
      const who = neurons.find((n) => n.agent === child.assigneeAgentId);
      if (who)
        task.trace.push({
          actor: who.name,
          at: child.updatedAt,
          round: 1,
          label: "完成子任务",
          note: child.identifier + " · 子任务已完成",
        });
    }
    task.cloudRev = c.rev;
    task.trace.push({
      actor: neurons.find((n) => n.role === log.roleKey).name,
      label: "汇总交付",
      note: result,
      runner: "paperclip",
      round: 1,
      at: log.createdAt,
    });
    task.phase = "review";
    change = true;
  }
  if (task.phase === "rehearsed" && c.delivery?.decision === "accept") {
    task.phase = "accepted";
    task.trace.push({
      actor: "皓湖工作区",
      at: c.delivery.at,
      round: 1,
      label: "正式签收回执",
      note: task.issue + " 已由所有者在原案卷完成签收。",
    });
    change = true;
  }
  if (change) update(task, row.rev);
}
const agency = createCenter({ ledger, workspace, pc, rule });
async function act(d, op, b, admin) {
  if (["agency-action", "merchant"].includes(op))
    return agency.perform(op, d, b);
  const { resources, neurons } = await catalog(
    op === "dispatch" || op === "configure",
  );
  if (op === "dispatch")
    return agency.perform(op, d, b, { resources, neurons });
  const r = resources.find((x) => x.scene === b.scene);
  if (op === "configure") {
    check(admin);
    return configure(d, r, b);
  }
  if (op === "state") {
    if (!polling)
      polling = syncCase().finally(() => {
        polling = null;
      });
    await polling;
  }
  const me = d.me;
  const row = entry();
  const t = row?.value && JSON.parse(row.value);
  const p = rule(scene).policy;
  const allowed =
    t && roles(p, me.id).length && roles(t.participants, me.id).length;
  const actions = allowed ? permitted(t, p, me.id) : [];
  if (op === "state") {
    const active = resources
      .map((r) => {
        const a = rule(r.scene);
        const duties = roles(a.policy, me.id);
        const canStart =
          r.active &&
          !!a.policy?.owners.includes(me.id) &&
          a.version === (r.version || "unit");
        return {
          ...r,
          rev: a.rev,
          mode: a.policy?.mode,
          policy: admin ? a.policy : undefined,
          duties,
          canStart,
        };
      })
      .filter((r) => admin || r.duties.length);
    const tasks = [];
    if (t && (admin || allowed)) {
      const { issueId, participants, ...visible } = t;
      tasks.push({
        ...visible,
        actions,
        participants: admin ? participants : undefined,
        waiting: admin ? participants[nextKey(t)] : undefined,
      });
    }
    return {
      admin,
      me,
      rehearsal: true,
      agency: agency.view(d, active),
      organization: d.organization,
      departments: d.departments,
      people: admin ? d.people : undefined,
      runner: "paperclip",
      resources: active,
      tasks,
      neurons: neurons
        .filter(
          (n) => admin || active.some((r) => r.memberRoles.includes(n.role)),
        )
        .map(({ role, name }) => ({ role, name })),
    };
  }
  check(
    t && b.id === t.id && actions.includes(op) && b.rev === t.rev,
    "无此待办或任务已更新",
    409,
  );
  check(
    typeof b.note === "string" &&
      b.note.trim().length >= 5 &&
      b.note.length <= 500 &&
      !detectSensitiveLeak(b.note),
    "请填写至少五个字的脱敏意见",
    422,
  );
  const c = (await plugin("flow-detail", { caseId: t.id })).case;
  check(
    c.companyId === workspace &&
      c.id === t.id &&
      c.rev === t.cloudRev &&
      !c.delivery &&
      c.state === "done",
    "交付版本已变动，请核对原案卷",
    409,
  );
  check(permitted(t, rule(scene).policy, me.id).includes(op));
  const append = (label) =>
    t.trace.push({ ...event(d, label, b.note.trim()), round: t.round });
  if (op === "recheck") {
    check(
      t.phase === "rehearsed" &&
        t.round === 1 &&
        rule(scene).rev === JSON.parse(row.snapshot).rev,
      "分工已更改，请核对原案卷",
      409,
    );
    t.round += 1;
    t.phase = "review";
    t.previousReceipt = { memory: t.memory, evidence: t.evidence };
    delete t.memory;
    delete t.evidence;
    append("发起复验");
  } else if (op === "review") {
    t.phase = "decision";
    append("复核通过");
  } else {
    // Virtual rehearsal approval cannot sign the user's original case.
    t.phase = "rehearsed";
    append("演练验收通过");
    t.memory = t.issue + " · 仅为演练记录。" + b.note.trim();
    t.evidence = "未代替所有者签收，未写入正式决策记忆。";
  }
  update(t, t.rev);
  return { id: t.id };
}
app.use((req, res, next) => {
  check(req.get("host") === "127.0.0.1:46377");
  res.set({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  });
  next();
});
// The tenant's only login is the JeecgBoot session exchange. This service
// deliberately serves neither a page nor an independent username/password API.
app.get("/ready", (_req, res) =>
  res.json({ tenant, workspace, ui: "business-flows", agency: 1 }),
);
app.use(express.json({ limit: "20kb" }));
const cookie = "hh733_org";
function sessionId(req) {
  return req.headers.cookie
    ?.split(/;\s*/)
    .find((x) => x.startsWith(cookie + "="))
    ?.slice(cookie.length + 1);
}
function openSession(req, res, token, d) {
  if (d.admin) assertAdmin(d);
  const key = randomBytes(32).toString("hex");
  sessions.delete(sessionId(req));
  sessions.set(key, {
    token,
    id: d.me.id,
    admin: d.admin,
    until: Date.now() + 8 * 3600000,
  });
  res.cookie(cookie, key, {
    path: "/haohu/",
    httpOnly: true,
    sameSite: "strict",
    maxAge: 8 * 3600000,
  });
  return res.json({ ok: true, prefix: "CMP" });
}
registerDeviceLogin(app, {
  tenant,
  directoryOrigin: directory,
  directory: identity,
  company: () => ({ company: workspace, prefix: "CMP" }),
  finish: openSession,
});
app.use(async (req, res, next) => {
  try {
    const exchange = req.path === "/organization/session";
    if (!exchange && !req.path.startsWith("/haohu/api/"))
      return res.status(404).end();
    const source = exchange ? directory : board;
    check(req.get("origin") === source);
    res.set({
      "Access-Control-Allow-Origin": source,
      Vary: "Origin",
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": exchange
        ? "Content-Type, X-Access-Token"
        : "Content-Type",
    });
    if (req.method === "OPTIONS") return res.status(204).end();
    check(req.method === "POST" && req.is("application/json"));
    const b = req.body,
      op = req.path.split("/").pop();
    if (exchange) {
      check(b.tenant === tenant && req.get("X-Access-Token"));
      const token = req.get("X-Access-Token");
      const d = await identity(token);
      assertAdmin(d);
      return openSession(req, res, token, d);
    }
    check(b.companyId === workspace && req.path === "/haohu/api/" + op);
    const s = sessions.get(sessionId(req));
    check(
      s && s.until > Date.now(),
      "请从组织管理登录，点击「智能协同」进入皓湖。",
      401,
    );
    const d = await identity(s.token);
    check(
      d.me.id === s.id && d.admin === s.admin,
      "组织身份已变化，请重新登录",
      401,
    );
    if (d.admin) assertAdmin(d);
    if (op === "profile")
      return res.json({
        admin: d.admin,
        tenant,
        companyId: workspace,
        person: d.me.id,
      });
    check(
      b.view === (d.admin ? "admin" : "client"),
      "请从当前组织身份重新进入",
      403,
    );
    check(
      [
        "configure",
        "state",
        "dispatch",
        "merchant",
        "agency-action",
        "review",
        "accept",
        "recheck",
      ].includes(op),
      "此操作未开放",
      404,
    );
    if (op === "configure") assertAdmin(d);
    return res.json(await act(d, op, b, d.admin));
  } catch (e) {
    next(e);
  }
});
app.use((e, req, res, _next) => {
  if (e instanceof UserError)
    return res.status(e.status).json({ error: e.message });
  console.warn(
    "操作未完成",
    req.path,
    e.code || e.name,
    e.stack?.split("\n")[1]?.slice(0, 120),
  );
  res.status(503).json({ error: "暂时无法加载，请重新连接组织或刷新任务。" });
});
const server = app.listen(46377, "127.0.0.1", () =>
  console.log("皓湖演练服务已启动 733"),
);
for (const sig of ["SIGTERM", "SIGINT"])
  process.once(sig, () =>
    server.close(() => {
      ledger.close();
      process.exit(0);
    }),
  );
