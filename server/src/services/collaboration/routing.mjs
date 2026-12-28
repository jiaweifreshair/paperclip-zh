import { merchantDirectory } from "./merchants.mjs";
import { randomUUID } from "node:crypto";
import {
  FlowEngine,
  detectSensitiveLeak,
} from "../../../../packages/plugins/plugin-zhimai-org/src/flows/engine.ts";
import { CompanyEventStream } from "../../../../packages/plugins/plugin-zhimai-org/src/events/stream.ts";
import { DecisionMemoryStore } from "../../../../packages/plugins/plugin-zhimai-org/src/memory/decisions.ts";
import { executeTeam } from "./runner.mjs";

export const ns = "plugin_zhimai_org_52870edbee";
export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(ok, message = "无权执行此操作", code = 403) {
  if (!ok) throw new UserError(code, message);
}
const roles = ["owners", "reviewers", "deciders", "partners"];
const ids = (policy) => roles.flatMap((key) => policy[key]);
const permits = (policy, id) => !!policy && ids(policy).includes(id);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const required = (v, min = 1, max = 500) => {
  check(
    typeof v === "string" &&
      v.trim().length >= min &&
      v.trim().length <= max &&
      !v.includes("\0") &&
      !detectSensitiveLeak(v),
    `请填写 ${min} 至 ${max} 字的脱敏内容`,
    422,
  );
  return v.trim();
};
export function policyFor(input, allowed) {
  const mode = input?.mode;
  check(
    ["auto", "manual", "review", "decision"].includes(mode),
    "请指定协同方式",
    422,
  );
  const policy = { mode };
  for (const key of roles) {
    const a = input[key];
    check(
      Array.isArray(a) && a.length <= 200 && a.every((id) => allowed(key, id)),
      "成员已停用、超出组织或超出授权范围",
      422,
    );
    policy[key] = [...new Set(a)];
  }
  check(policy.owners.length, "至少需要一位负责人", 422);
  if (mode === "review") check(policy.reviewers.length, "请指定复核人", 422);
  if (mode === "decision") check(policy.deciders.length, "请指定决策人", 422);
  if (mode !== "decision")
    check(!policy.deciders.length, "当前模式不需要决策人", 422);
  if (!["decision", "review"].includes(mode))
    check(!policy.reviewers.length, "当前模式不需要复核人", 422);
  return policy;
}
export function subPolicy(p, selection) {
  if (!selection) return p;
  const result = policyFor(
    {
      ...p,
      partners: selection.partners ?? p.partners,
      reviewers: selection.reviewers ?? p.reviewers,
      deciders: selection.deciders ?? p.deciders,
    },
    (key, id) => p[key].includes(id),
  );
  check(!p.reviewers.length || result.reviewers.length, "不能跳过复核", 422);
  return result;
}
function nextRole(phase, p) {
  if (phase === "queued") return "owners";
  if (phase === "review") return "reviewers";
  if (phase === "decision") return p.mode === "manual" ? "owners" : "deciders";
}
function taskActions(t, p, uid) {
  const role = nextRole(t.phase, t.participants);
  if (!role) return [];
  const actions =
    permits(p, uid) && permits(t.participants, uid) ? ["comment"] : [];
  if (t.participants[role].includes(uid) && p[role].includes(uid)) {
    if (t.phase === "queued") actions.push("run");
    else
      actions.push(
        t.phase === "review" && t.participants.mode === "decision"
          ? "review"
          : "accept",
        "return",
      );
  }
  return actions;
}

// Every plugin write and the corresponding routing change share the same PG transaction.
function host(query, company, person, auth, gate) {
  const ctx = {
    db: {
      namespace: ns,
      query,
      async execute(s, values) {
        const result = await query(s, values);
        return { rowCount: result.count };
      },
      async executeAtomic(writes) {
        for (const write of writes) {
          const result = await query(write.sql, write.params);
          check(result.count === 1, "数据已变更，请刷新后重试", 409);
        }
      },
    },
    activity: {
      log: async (event) => {
        check(event.companyId === company);
        await query(
          `INSERT INTO ${ns}.company_events(company_id,event_type,entity_type,entity_id,payload)
                  VALUES ($1,'collaboration.audit',$2,$3,$4::jsonb)`,
          [
            company,
            event.entityType,
            event.entityId,
            JSON.stringify({
              actor: person.id,
              message: event.message,
              meta: event.metadata,
            }),
          ],
        );
      },
    },
  };
  const events = new CompanyEventStream(ctx);
  const engine = new FlowEngine(ctx, {
    memories: new DecisionMemoryStore(ctx),
    events,
    directory: {
      lock(c, id) {
        check(c === company && auth.admin && person.id === id);
        return {
          sql: `UPDATE ${ns}.jeecg_directory SET tenant=tenant WHERE company_id=$1 AND tenant=$2`,
          params: [c, auth.tenant],
        };
      },
      mayDeliver(row, user, action) {
        return (
          row.companyId === company &&
          row.id === gate.id &&
          user === person.id &&
          gate.action === action
        );
      },
    },
  });
  return { engine, events };
}

export async function collaborate(sql, auth, issuer, op, input = {}, accounting = {}) {
  return sql.begin(async (tx) => {
    // Plugin SDK passes JSON already serialized. Force text parameters so postgres.js
    // does not serialize the same payload again as a JSON string.
    const q = (s, params = []) =>
      tx.unsafe(s.replace(/(\$\d+)::jsonb/g, "$1::text::jsonb"), params);
    const me = auth.me;
    const writing = op !== "state";
    const [org] = await q(
      `SELECT d.company_id FROM ${ns}.jeecg_directory d JOIN public.companies c ON c.id=d.company_id
    WHERE d.tenant=$1 AND d.issuer=$2 AND c.status='active' ${writing ? "FOR UPDATE OF d" : ""}`,
      [auth.tenant, issuer],
    );
    check(org, "该组织尚未绑定智脉工作区");
    if (input.companyId !== undefined)
      check(input.companyId === org.company_id, "工作区已变更，请重新进入");
    const c = org.company_id,
      gate = {};
    const { engine, events } = host(q, c, me, auth, gate);
    const neurons = await q(
      `SELECT i.role_key AS role,i.display_name AS name,a.id AS agent,
      a.runtime_config->'collaboration' AS execution,a.adapter_config->>'model' AS "nativeModel",
      a.title,a.capabilities,
      CASE WHEN p.id IS NULL THEN a.budget_monthly_cents
           WHEN p.is_active AND p.hard_stop_enabled THEN p.amount ELSE 0 END AS budget,
      CASE WHEN a.spend_month_utc=to_char(now() at time zone 'UTC','YYYY-MM') THEN a.spent_monthly_cents ELSE 0 END AS spent
    FROM ${ns}.org_identities i JOIN public.agents a ON a.company_id=i.company_id AND a.id=i.agent_id
    LEFT JOIN public.budget_policies p ON p.company_id=a.company_id AND p.scope_type='agent'
      AND p.scope_id=a.id AND p.metric='billed_cents' AND p.window_kind='calendar_month_utc'
    WHERE i.company_id=$1 AND i.status='active' AND i.owned_by_company AND a.status IN ('active','running','idle')
    ORDER BY i.role_key`,
      [c],
    );
    const neuron = (key) => neurons.find((n) => n.role === key);
    const rules = await q(
      `SELECT scene,policy,rev FROM ${ns}.collaboration_rules WHERE company_id=$1`,
      [c],
    );
    const rule = (scene) => rules.find((r) => r.scene === scene);
    const groups = await q(
      `SELECT DISTINCT ON (scene) scene,name,rev,enabled,spec,version FROM ${ns}.flow_definitions
    WHERE company_id=$1 AND scene ~ '^gang_[a-f0-9]{32}$' ORDER BY scene,length(version) DESC,version DESC`,
      [c],
    );
    const resources = [
      ...groups.map((g) => ({
        scene: g.scene,
        name: g.name,
        version: g.version,
        groupRev: g.rev,
        ...g.spec.ganglion,
        active:
          g.enabled && g.spec.ganglion.memberRoles.every((k) => neuron(k)),
      })),
      ...neurons.map((n) => ({
        scene: "unit_" + n.role,
        leadRole: n.role,
        memberRoles: [n.role],
        name: n.name,
        active: true,
      })),
    ];
    const resource = (scene) => resources.find((x) => x.scene === scene);
    const audit = (kind, id, details) =>
      events.emit(c, kind, "collaboration", id, { userId: me.id, ...details });
    const merchants = merchantDirectory({ q, ns, company: c, check, uuid, required, auth, audit });
    if (op === "merchant") return merchants.save(input);
    if (op === "link-merchant") return merchants.link(input);
    if (op === "configure") {
      check(auth.admin);
      const p = policyFor(input.policy, (_, id) =>
        auth.people.some((person) => person.id === id),
      );
      let scene = input.scene;
      if (input.group) {
        if (scene) check(resource(scene)?.version, "未找到神经节", 404);
        const group = input.group;
        const saved = await engine.ganglions.save(c, me.id, {
          name: required(group.name, 1, 100),
          mission: required(group.mission),
          sop: required(group.sop, 1, 2000),
          memberRoles: group.memberRoles,
          leadRole: group.leadRole,
          ...(scene ? { scene, expectedRev: input.groupRev } : {}),
        });
        scene = saved.scene;
      } else {
        const n = resource(scene);
        check(n?.active, "请先选择可用的神经元或神经节", 422);
        if (!n.version) {
          const spec = {
            scene,
            name: n.name,
            steps: [
              {
                code: "D01",
                name: "独立执行",
                mode: "draft",
                role: n.leadRole,
                roleName: n.name,
                requiredFields: ["目标"],
                draftAllowedFields: ["目标"],
                output: "按目标提交成果",
              },
            ],
          };
          await q(
            `INSERT INTO ${ns}.flow_definitions(id,company_id,scene,version,name,spec)
          VALUES ($1,$2,$3,'v1',$4,$5::jsonb) ON CONFLICT(company_id,scene,version) DO NOTHING`,
            [randomUUID(), c, scene, n.name, JSON.stringify(spec)],
          );
        }
      }
      const prev = rule(scene);
      check((prev?.rev ?? 0) === input.rev, "配置已被他人修改，请刷新", 409);
      await q(
        `INSERT INTO ${ns}.collaboration_rules AS r(company_id,scene,policy,changed_by)
      VALUES ($1,$2,$3::jsonb,$4) ON CONFLICT(company_id,scene) DO UPDATE SET policy=excluded.policy,
      rev=r.rev+1,changed_by=excluded.changed_by,updated_at=now()`,
        [c, scene, JSON.stringify(p), me.id],
      );
      await audit("collaboration.configured", scene, {
        revision: input.rev + 1,
        policy: p,
      });
      return { scene, rev: input.rev + 1 };
    }
    if (op === "state") {
      const admin = input.view === "admin";
      check(!admin || auth.admin, "仅协同管理员可打开管理端");
      const visible = resources.filter(
        (r) => admin || permits(rule(r.scene)?.policy, me.id),
      );
      const list = visible.map((r) => {
        const conf = rule(r.scene);
        return {
          ...r,
          needsSales: r.memberRoles.some(key => {
            const n=neuron(key);
            return n?.execution ? n.execution.tool!=="none" : !n?.nativeModel && process.env.ZM_RUNNER==="statistics";
          }),
          rev: conf?.rev ?? 0,
          policy: admin ? conf?.policy : undefined,
          mode: conf?.policy.mode,
          canStart: !!conf?.policy.owners.includes(me.id) && r.active,
          duties: roles.filter((k) => conf?.policy[k].includes(me.id)),
        };
      });
      const rows = await q(
        `SELECT r.*,f.materials->'目标'->>'value' AS title,f.name,f.delivery,
        m.summary AS memory,m.rationale AS evidence,shop.name AS merchant_name,
        fd.spec->'ganglion'->'memberRoles' AS expected_roles
      FROM ${ns}.collaboration_routes r JOIN ${ns}.flow_cases f ON f.company_id=r.company_id AND f.id=r.case_id
      LEFT JOIN ${ns}.flow_definitions fd ON fd.company_id=r.company_id AND fd.id=f.definition_id
      LEFT JOIN ${ns}.collaboration_merchants shop ON shop.company_id=r.company_id AND shop.id=r.merchant_id
      LEFT JOIN ${ns}.decision_memories m ON m.case_id=f.id AND m.company_id=f.company_id AND m.status='active'
      WHERE r.company_id=$1 AND ($2::boolean OR EXISTS (SELECT 1 FROM ${ns}.collaboration_rules a
        WHERE a.company_id=r.company_id AND a.scene=r.scene
        AND (a.policy->'owners' || (a.policy->'reviewers') || (a.policy->'deciders') || (a.policy->'partners')) ? $3
        AND (r.participants->'owners' || (r.participants->'reviewers') || (r.participants->'deciders') || (r.participants->'partners')) ? $3))
      ORDER BY r.created_at DESC`,
        [c, admin, me.id],
      );
      const tasks = rows.map((t) => {
        const p = rule(t.scene).policy,
          key = nextRole(t.phase, t.participants);
        const waiting = key
          ? t.participants[key].filter((id) => p[key].includes(id))
          : [];
        return {
          id: t.case_id,
          scene: t.scene,
          rev: t.rev,
          round: t.round,
          phase: t.phase,
          title: t.title,
          name: t.name,
          trace: t.trace,
          actions: taskActions(t, p, me.id),
          memory: t.memory,
          evidence: t.evidence,
          createdAt: t.created_at,
          merchantName: t.merchant_name,
          ...(admin ? {
            merchantId: t.merchant_id,
            classificationRev: t.classification_rev,
            createdBy: t.created_by,
            expectedRuns: Array.isArray(t.expected_roles) ? t.expected_roles.length : 1,
          } : {}),
          waiting: admin ? waiting : undefined,
          needsTransfer:
            admin &&
            !!key &&
            !waiting.some((id) => auth.people.some((u) => u.id === id)),
          participants: admin ? t.participants : undefined,
        };
      });
      return {
        admin,
        me,
        organization: auth.organization,
        departments: auth.departments.filter(
          (d) => admin || me.departments.includes(d.id),
        ),
        people: admin ? auth.people : undefined,
        resources: list,
        merchants: await merchants.list(admin),
        tasks,
        neurons: neurons
          .filter(
            (n) => admin || visible.some((v) => v.memberRoles.includes(n.role)),
          )
          .map(({ role, name }) => ({ role, name })),
      };
    }
    let t, flow;
    const record = (label, note, actor = me.name, id = me.id, extra = {}) => {
      t.trace.push({
        label,
        note,
        actor,
        id,
        at: new Date().toISOString(),
        round: t.round,
        ...extra,
      });
    };
    if (op === "create") {
      const conf = rule(input.scene),
        res = resource(input.scene);
      check(conf?.policy.owners.includes(me.id), "仅授权负责人可派单");
      check(
        res?.active && input.rev === conf.rev,
        "配置已更新或岗位不可用，请刷新",
        409,
      );
      check(uuid.test(input.requestId), "缺少派单编号", 422);
      const [prior] = await q(
        `SELECT case_id FROM ${ns}.collaboration_routes WHERE company_id=$1 AND created_by=$2 AND request_id=$3`,
        [c, me.id, input.requestId],
      );
      if (prior) return { id: prior.case_id, replayed: true };
      if (input.merchantId != null) await merchants.validate(input.merchantId, me.id, input.merchantRev);
      const title = required(input.title, 4);
      const participants = subPolicy(conf.policy, input.selection);
      flow = (
        await engine.startCase(c, {
          scene: res.scene,
          materials: { 目标: title },
          boardUserId: me.id,
          autoOrchestrate: false,
        })
      ).case;
      t = {
        case_id: flow.id,
        scene: res.scene,
        rev: 0,
        phase: "queued",
        participants,
        round: 1,
        trace: [],
      };
      record("发起任务", title);
    } else {
      check(uuid.test(input.id), "任务不存在", 404);
      [t] = await q(
        `SELECT * FROM ${ns}.collaboration_routes WHERE case_id=$1 AND company_id=$2 FOR UPDATE`,
        [input.id, c],
      );
      check(t, "任务不存在", 404);
      const policy = rule(t.scene).policy;
      check(
        taskActions(t, policy, me.id).includes(op) ||
          (op === "handover" &&
            auth.admin &&
            nextRole(t.phase, t.participants)),
      );
      check(input.rev === t.rev, "此任务已处理，请刷新", 409);
      flow = (await engine.readCase(c, t.case_id)).case;
      if (op === "handover") {
        const key = nextRole(t.phase, t.participants);
        check(
          policy[key].includes(input.person) &&
            auth.people.some((u) => u.id === input.person),
          "仅可移交给此资源中同职责的在职成员",
          422,
        );
        t.participants[key] = [input.person];
        record(
          "移交待办",
          auth.people.find((u) => u.id === input.person).name +
            " · " +
            required(input.note, 5),
        );
      } else if (op === "comment") {
        record("补充说明", required(input.note));
      } else if (op === "review") {
        record("复核通过", required(input.note, 5));
        t.phase = "decision";
      } else if (op === "accept" || op === "return") {
        const proof = required(input.note, 5);
        gate.id = t.case_id;
        gate.action = op;
        flow = (
          await engine.decideDelivery(c, {
            caseId: t.case_id,
            expectedRev: flow.rev,
            decision: op,
            proof,
            caller: { userId: me.id, verifiedBoard: true },
          })
        ).case;
        record(op === "accept" ? "验收通过" : "退回修改", proof);
        if (op === "return") {
          t.round++;
          t.phase = "queued";
        } else t.phase = "accepted";
      }
    }
    if (op === "run" || (op === "create" && t.participants.mode !== "manual")) {
      const res = resource(t.scene);
      check(
        res?.active && flow.state === "draft_pending",
        "执行岗位或任务状态已变更",
        409,
      );
      const spec = await q(
        `SELECT spec FROM ${ns}.flow_definitions WHERE company_id=$1 AND id=$2`,
        [c, flow.definitionId],
      );
      const team = spec[0].spec.ganglion ?? res;
      const members = team.memberRoles.map(neuron);
      check(members.every(Boolean), "该任务有已停用的原始成员", 409);
      const reports = await executeTeam({
        members,
        leadRole: team.leadRole,
        mission: team.mission,
        sop: team.sop,
        goal: flow.materials.目标.value,
        notes: t.trace
          .filter((i) => ["退回修改", "补充说明"].includes(i.label))
          .map((i) => i.note),
      }, accounting);
      for (const r of reports) {
        record(
          r.lead ? "汇总交付" : "提交结果",
          required(r.text, 1, 3500),
          r.name,
          r.agent,
          { runId: r.runId, runner: r.runner, receipt: r.receipt },
        );
      }
      const lead = reports.at(-1);
      const result = await engine.submitStep(c, {
        caseId: flow.id,
        expectedRev: flow.rev,
        action: "draft",
        draftText: lead.text,
        caller: {
          roleKey: team.leadRole,
          agentId: lead.agent,
          runId: lead.runId,
        },
      });
      check(result.case.state === "done", "交付尚未完成", 409);
      t.phase =
        t.participants.mode === "auto"
          ? "closed"
          : t.participants.reviewers.length
            ? "review"
            : "decision";
    }
    if (!t.rev) {
      await q(
        `INSERT INTO ${ns}.collaboration_routes(case_id,company_id,scene,created_by,request_id,participants,phase,trace,merchant_id)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9)`,
        [
          flow.id,
          c,
          t.scene,
          me.id,
          input.requestId,
          JSON.stringify(t.participants),
          t.phase,
          JSON.stringify(t.trace),
          input.merchantId ?? null,
        ],
      );
    } else {
      await q(
        `UPDATE ${ns}.collaboration_routes SET participants=$1::jsonb,phase=$2,rev=rev+1,round=$3,trace=$4::jsonb,updated_at=now()
      WHERE company_id=$5 AND case_id=$6`,
        [
          JSON.stringify(t.participants),
          t.phase,
          t.round,
          JSON.stringify(t.trace),
          c,
          t.case_id,
        ],
      );
    }
    await audit("collaboration." + op, t.case_id, {
      phase: t.phase,
      revision: t.rev + 1,
    });
    return { id: t.case_id, rev: t.rev + 1, phase: t.phase };
  });
}
