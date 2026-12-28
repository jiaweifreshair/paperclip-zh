import { isDeepStrictEqual as equal } from "node:util";
import { pack, marker, verifyResult, labels, measure } from "./quality.mjs";
import { check, UserError } from "../../services/collaboration/routing.mjs";

const now = () => new Date().toISOString();
export const endPhase = (t) =>
  t.policy.mode === "auto"
    ? "closing"
    : t.policy.reviewers.length
      ? "review"
      : "decision";
export function description(t, slot) {
  return (
    marker +
    "\n" +
    JSON.stringify(pack(t, slot)) +
    "\n\n" +
    t.period +
    " · " +
    labels[t.kind] +
    " · 第 " +
    t.round +
    " 轮\n仅对本店归一化样本做核算与建议，禁止外部经营操作。"
  );
}
function identity(t, slot, issue, workspace) {
  check(
    issue.id === slot.issueId &&
      issue.companyId === workspace &&
      issue.description === description(t, slot) &&
      !issue.parentId &&
      issue.createdByUserId === "local-board",
    "工单或关联输入已变更，请核对",
    409,
  );
}
export function dispatcher({ pc, workspace, read, list, write, rule }) {
  const prefix = "companies/" + workspace;
  const busy = new Set();
  let timer;
  function kick(delay = 0) {
    if (timer && delay > 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        pump();
      } catch (e) {
        console.warn("商家队列读取失败", e.name);
      }
    }, delay);
    timer.unref();
  }
  function pump() {
    const tasks = list().filter((t) =>
      ["ready", "running", "closing"].includes(t.phase),
    );
    if (!tasks.length) return;
    const occupied = new Set(
      tasks.flatMap((t) =>
        t.slots
          .filter((s) => (s.issueId || s.attempted) && !s.result)
          .map((s) => s.agent),
      ),
    );
    for (const t of tasks.sort((a, b) =>
      a.priority === b.priority
        ? a.createdAt.localeCompare(b.createdAt)
        : a.priority === "high"
          ? -1
          : 1,
    )) {
      if (busy.has(t.id) || busy.size >= 6 || t.nextAt > Date.now()) continue;
      const slot = t.slots.find((s) => !s.result);
      if (t.phase !== "closing" && slot && !slot.issueId && !slot.attempted) {
        if (occupied.has(slot.agent)) continue;
        occupied.add(slot.agent);
      }
      busy.add(t.id);
      void step(t)
        .catch((e) => {
          const current = read(t.id);
          if (!current || current.rev !== t.rev) return;
          t.errors = (t.errors || 0) + 1;
          const unavailable = !(e instanceof UserError) || e.status >= 500;
          t.nextAt = Date.now() + Math.min(30000, t.errors * 3500);
          if (unavailable && t.errors < 5) {
            write(t);
            return;
          }
          t.retryPhase = t.phase;
          t.phase = "blocked";
          t.error = unavailable ? "服务连接中断，请核对工单后重试" : e.message;
          write(t, "校验拦截", t.error);
        })
        .catch((e) => console.warn("商家队列写入冲突", e.name))
        .finally(() => {
          busy.delete(t.id);
          kick(150);
        });
    }
    if (!busy.size)
      kick(
        Math.max(
          350,
          Math.min(
            4000,
            ...tasks.map((t) => Math.max(350, (t.nextAt || 0) - Date.now())),
          ),
        ),
      );
  }
  async function evidence(t, s, issue) {
    identity(t, s, issue, workspace);
    check(["in_review", "done"].includes(issue.status), "工单尚未交付", 409);
    const route = "issues/" + s.issueId;
    const doc = await pc(route + "/documents/shop-delivery");
    const d = doc.document ?? doc;
    check(
      d.updatedByAgentId === s.agent && typeof d.body === "string",
      "交付人或文档不匹配",
      409,
    );
    let evidence;
    try {
      evidence = JSON.parse(d.body.trim().split("\n").at(-1));
    } catch {}
    check(
      evidence && /^[0-9a-f-]{36}$/.test(evidence.runId),
      "未收到有效的岗位凭据",
      409,
    );
    const run = await pc("heartbeat-runs/" + evidence.runId);
    check(
      run.id === evidence.runId &&
        run.agentId === s.agent &&
        run.companyId === workspace &&
        (run.issueId ?? run.contextSnapshot?.issueId) === s.issueId,
      "运行凭据与岗位不匹配",
      409,
    );
    if (["queued", "running"].includes(run.status)) return null;
    check(
      run.status === "succeeded" && run.exitCode === 0,
      "运行没有成功结束",
      409,
    );
    verifyResult(t, s, evidence, run.id);
    if (s.result)
      check(equal(s.result, evidence), "交付内容已变更，需要重新核对", 409);
    return evidence;
  }
  async function step(t) {
    const s = t.slots.find((s) => !s.result);
    if (t.phase === "closing") {
      check(!s && t.slots.length > 0, "未收齐岗位结果", 409);
      for (const u of t.slots) {
        const route = "issues/" + u.issueId;
        const issue = await pc(route);
        check(await evidence(t, u, issue), "请等执行结束", 409);
        check(
          issue.status === "in_review" || u.closing,
          "工单已在别处处理，请核对",
          409,
        );
      }
      for (const u of t.slots) {
        const route = "issues/" + u.issueId;
        const issue = await pc(route);
        identity(t, u, issue, workspace);
        if (issue.status === "done" && u.closing) continue;
        check(issue.status === "in_review", "工单状态已变化", 409);
        u.closing = true;
        write(t);
        const r = await pc(
          route,
          {
            status: "done",
            comment:
              "【虚拟商家演练】" +
              (t.policy.mode === "auto"
                ? "校验后自动交付，无人工签字。"
                : "组织角色完成演练验收。") +
              "仅结清该演练工单，不代表所有者签收或经营授权。",
          },
          "PATCH",
        );
        check(r.id === u.issueId && r.status === "done", "等待工单结清", 409);
      }
      t.phase = t.policy.mode === "auto" ? "closed" : "accepted";
      t.ended = now();
      t.error = "";
      write(t, "已归档", t.slots.map((a) => a.issue).join("、") + " 已结清");
      return;
    }
    check(s && t.slots.length, "没有执行岗位", 409);
    if (!s.issueId) {
      const a = rule(t.scene);
      check(
        a.policy?.owners.includes(t.owner) && a.version === t.version,
        "岗位或负责人变更，请重新分配",
        409,
      );
      const ref =
        "ZM" + t.id.replaceAll("-", "").slice(0, 12) + "R" + t.round + s.role;
      const title = "【演练 " + t.code + "】" + labels[t.kind] + " · " + ref;
      let issue;
      if (s.attempted) {
        const found = await pc(prefix + "/issues?q=" + encodeURIComponent(ref));
        const matches = found.filter(
          (x) => x.companyId === workspace && x.title === title,
        );
        check(
          matches.length === 1,
          "派单结果暂不确定，请按工单号核对后恢复，避免重派",
          409,
        );
        issue = matches[0];
      } else {
        t.phase = "running";
        s.attempted = true;
        s.started = now();
        write(t, "派往岗位", s.name);
        const draft = {
          title,
          description: description(t, s),
          status: "todo",
          priority: t.priority,
          assigneeAgentId: s.agent,
        };
        if (s.previous) {
          const past = t.history.at(-1);
          const old = past.slots.find((q) => q.agent === s.agent);
          const origin = await pc("issues/" + s.previous);
          identity(
            { ...t, round: past.round, values: past.values },
            old,
            origin,
            workspace,
          );
          check(origin.status === "in_review", "原工单状态已变更", 409);
          issue = await pc(
            "issues/" + s.previous,
            {
              ...draft,
              assigneeUserId: null,
              comment: "演练复核已退回，按本轮重新提交的输入复算。",
            },
            "PATCH",
          );
        } else issue = await pc(prefix + "/issues", draft);
      }
      check(
        issue.companyId === workspace &&
          issue.id &&
          /^CMP-\d+$/.test(issue.identifier),
        "工单归属异常",
        409,
      );
      s.issueId = issue.id;
      s.issue = issue.identifier;
      t.nextAt = Date.now() + 2800;
      t.errors = 0;
      write(
        t,
        s.previous ? "原工单重新执行" : "工单已创建",
        s.issue + " · " + s.name,
      );
      return;
    }
    const issue = await pc("issues/" + s.issueId);
    identity(t, s, issue, workspace);
    if (issue.status === "blocked") {
      check(
        issue.assigneeAgentId === s.agent &&
          !issue.checkoutRunId &&
          !issue.executionRunId,
        "原工单已移交或尚有执行，请核对",
        409,
      );
      if (!t.resumeRequested) {
        t.canResume = true;
        check(false, "岗位执行中断，负责人可重试原工单", 409);
      }
      // A user explicitly requested this single retry. A timeout after PATCH
      // must never cause the dispatcher to send a second automatic wakeup.
      t.resumeRequested = false;
      s.resumed = now();
      write(t, "恢复原工单", s.issue);
      const reopened = await pc(
        "issues/" + s.issueId,
        { status: "todo", comment: "演练负责人已核实，按本轮原始输入重试。" },
        "PATCH",
      );
      check(
        reopened.id === s.issueId &&
          ["todo", "in_progress"].includes(reopened.status),
        "恢复未确认，请核对原工单",
        409,
      );
      t.nextAt = Date.now() + 2800;
      write(t);
      return;
    }
    t.resumeRequested = false;
    if (["todo", "in_progress", "backlog"].includes(issue.status)) {
      check(
        Date.now() - Date.parse(s.resumed || s.started) < 900000,
        "已等待 15 分钟，请复查运行状态",
        409,
      );
      t.nextAt = Date.now() + 3800;
      t.errors = 0;
      write(t);
      return;
    }
    check(
      issue.status === "in_review",
      "岗位未返回可核对的交付，状态 " + issue.status,
      409,
    );
    const result = await evidence(t, s, issue);
    if (!result) {
      t.nextAt = Date.now() + 1700;
      write(t);
      return;
    }
    s.result = result;
    s.finished = now();
    t.errors = 0;
    t.nextAt = 0;
    const all = t.slots.every((u) => u.result);
    if (all) {
      check(
        new Set(t.slots.map((u) => u.result.runId)).size === t.slots.length,
        "运行凭据重复",
        409,
      );
      t.phase = endPhase(t);
      t.verifiedAt = now();
      t.summary = measure(t.kind, t.values).summary;
    }
    write(t, "逐项核对通过", s.name + " · " + s.issue + " · " + result.advice);
  }
  return { kick, busy };
}
