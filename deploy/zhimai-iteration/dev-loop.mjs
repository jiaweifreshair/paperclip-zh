import { syncRdOntology } from "./rd-ontology.mjs";
import { devSchemas, valid } from "./dev-schema.mjs";
import { digestOf, requestFor } from "./import-client.mjs";
import { projectSteps, team } from "./workflow.mjs";
import { fingerprint, runLocalTests } from "./dev-test.mjs";

class ReviewError extends Error {}
function check(
  ok,
  message = "项目、流程版本或步骤与当前记录不符，请重新查看进度。",
) {
  if (!ok) throw new ReviewError(message);
}
const uuid = (value) => valid(devSchemas.test.properties.projectId, value);
const digest = (value) => valid(devSchemas.apply.properties.digest, value);
const version = team.templateVersion;
const actionStep = {
  develop: "D02",
  test: "D03",
  preflight: "D04",
  release: "RELEASE",
  verify: "D05",
};

// The worker exposes up to 400 characters of each sanitized handoff, in
// step_seq order. Keep identifiers at the front; discard superseded rounds.
function evidenceFrom(log) {
  const record = {};
  for (const entry of log) {
    if (entry.kind !== "draft") continue;
    const code = entry.stepCode;
    const fields = entry.sanitizedSummary?.split(" ", 1)[0].split("|") ?? [];
    if (code === "D01" || code === "D02") {
      for (const k of Object.keys(record)) delete record[k];
      if (code === "D02" && fields[0] === "rd1" && digest(fields[1]))
        record.candidate = fields[1];
    }
    if (code === "D03") {
      delete record.test;
      const [tag, candidate, verdict, passed, failed] = fields;
      if (
        tag === "rd1" &&
        candidate === record.candidate &&
        ["pass", "fail"].includes(verdict) &&
        /^\d+$/.test(passed) &&
        /^\d+$/.test(failed) &&
        Number(passed) + Number(failed) > 0 &&
        (verdict === "pass") === (Number(failed) === 0)
      ) {
        record.test = {
          candidate,
          verdict,
          passed: Number(passed),
          failed: Number(failed),
        };
      }
    }
    if (code === "D04") {
      delete record.artifact;
      delete record.release;
      delete record.verified;
      if (
        fields[0] === "rd1" &&
        fields[1] === record.candidate &&
        digest(fields[2]) &&
        record.test?.verdict === "pass"
      )
        record.artifact = fields[2];
    }
    if (code === "RELEASE") {
      delete record.release;
      if (
        fields[0] === "rd1" &&
        fields[1] === record.artifact &&
        digest(fields[2]) &&
        ["pass", "fail"].includes(fields[3])
      )
        record.release = {
          deployed: fields[2],
          health: fields[3],
          matched: fields[1] === fields[2],
        };
    }
    if (code === "D05")
      record.verified =
        fields[0] === "rd1" &&
        fields[1] === record.artifact &&
        digest(record.artifact);
  }
  return record;
}

function viewOf(raw, scope, steps, caseId) {
  const { case: row, currentStep, steps: log } = raw;
  check(
    uuid(row.id) &&
      (!caseId || row.id === caseId) &&
      row.companyId === scope.companyId &&
      row.scene === scope.scene &&
      row.definitionVersion === version &&
      Number.isSafeInteger(row.rev) &&
      row.rev >= 0 &&
      Array.isArray(log) &&
      typeof row.manualTransfer === "boolean",
  );
  const done = row.state === "done";
  const closed = done || row.state === "stopped";
  const expected = steps[row.nextIndex];
  if (!closed) {
    check(
      expected &&
        currentStep?.code === expected.code &&
        currentStep.role === expected.role &&
        currentStep.mode === expected.mode,
    );
    check(
      row.state === "need" ||
        row.state === (expected.mode === "draft" ? "draft_pending" : "review"),
    );
  }
  const accepted =
    done && !row.manualTransfer && row.delivery?.decision === "accept";
  const proof = evidenceFrom(log);
  const handedOff = log.filter(
    (s) =>
      s.kind === "draft" ||
      s.kind === "confirmed" ||
      (s.kind === "review" && s.handoffHash),
  );
  const step = closed ? null : expected.code;
  const options = closed
    ? []
    : (expected.options ?? []).filter((o) => currentStep.options?.includes(o));
  return {
    ...scope,
    caseId: row.id,
    rev: row.rev,
    state: row.state,
    step,
    role: closed ? null : expected.role,
    skill: closed ? null : (expected.skill ?? null),
    task: closed ? null : expected.name,
    options,
    issueId: row.linkedIssueId ?? null,
    approvalId: row.activeApprovalId ?? null,
    manualTransfer: row.manualTransfer,
    accepted,
    awaitingDelivery: done && !row.manualTransfer && !row.delivery,
    ...proof,
    history: handedOff.map((s) => s.stepCode),
    testHandoff: proof.test
      ? (handedOff
          .findLast((s) => s.stepCode === "D03")
          ?.sanitizedSummary?.slice(0, 400) ?? null)
      : null,
    lastHandoff: handedOff.at(-1)?.sanitizedSummary?.slice(0, 400) ?? null,
    recommendation:
      step === "G03" && proof.test?.verdict !== "pass"
        ? "退回"
        : step === "G_RELEASE" &&
            !(proof.release?.matched && proof.release.health === "pass")
          ? "异常转人工"
          : null,
  };
}

async function prepareChange(c, v, root, profile) {
  const { caseId, expectedRev, action, evidence } = c;
  check(v.rev === expectedRev, "流程已有新进展，请刷新后重新预览。");
  check(
    !v.manualTransfer && !v.accepted && v.state !== "stopped",
    "该流程已验收、停止或转人工，不可继续自动处理。",
  );
  const params = { caseId, expectedRev };
  const healthy = v.release?.matched && v.release.health === "pass";
  if (action === "deliver") {
    check(
      v.awaitingDelivery &&
        (c.decision === "return" || (v.verified && healthy)),
      "交付尚未完成或缺少匹配的发布与复验证据。",
    );
    return {
      method: "deliver",
      params: { ...params, decision: c.decision, proof: evidence },
    };
  }
  check(
    (c.step ?? actionStep[action]) === v.step,
    "步骤不匹配，请先查看当前岗位的任务。",
  );
  async function candidateMatches(expected) {
    check(
      expected && root && (await fingerprint(root, profile)) === expected,
      "当前工作树与提交版本不一致，请退回开发后重测。",
    );
  }
  if (action === "confirm") {
    check(
      v.state === "review" && v.options.includes(c.decision),
      "该步骤不支持此决定。",
    );
    if (v.step === "G03" && c.decision === "通过") {
      check(
        v.test?.verdict === "pass",
        "本轮测试未通过或缺少实测记录，只能退回开发。",
      );
      const result = await runLocalTests(root, profile);
      check(
        result.candidate === v.candidate &&
          result.verdict === "pass" &&
          result.passed === v.test.passed,
        "同版本复核未通过，请退回开发。",
      );
    }
    if (v.step === "G04" && c.decision === "批准发布") {
      check(v.artifact && v.test?.verdict === "pass", "缺少制品或测试记录。");
      await candidateMatches(v.candidate);
    }
    if (v.step === "G_RELEASE" && c.decision === "已上线")
      check(healthy, "发布版本不符或健康检查未通过，请转人工。");
    if (v.step === "G05" && c.decision === "通过")
      check(healthy && v.verified, "缺少同一制品的复验记录。");
    return {
      method: "confirm",
      params: { ...params, decision: c.decision, proof: evidence },
    };
  }
  check(v.state === "draft_pending");
  let draftText = evidence,
    tests;
  switch (action) {
    case "draft":
      break;
    case "develop":
      await candidateMatches(c.candidate);
      check(
        v.test?.verdict !== "fail" || c.candidate !== v.candidate,
        "失败版本未发生变化，请先修复再提交。",
      );
      draftText = "rd1|" + c.candidate + " " + evidence;
      break;
    case "test":
      check(v.candidate === c.candidate, "没有对应候选版本，请核对开发交付。");
      tests = await runLocalTests(root, profile);
      check(tests.candidate === c.candidate, "测试时工作树已变化，不可回写。");
      draftText =
        [
          "rd1",
          tests.candidate,
          tests.verdict,
          tests.passed,
          tests.failed,
        ].join("|") +
        " 测试套件 " +
        tests.suite +
        "。" +
        tests.passed +
        " 项通过，" +
        tests.failed +
        " 项失败。" +
        (tests.failed
          ? "失败用例编号 " +
            tests.failedChecks.slice(0, 20).join("、") +
            "，请退回开发。"
          : "请复核测试范围。");
      break;
    case "preflight":
      check(
        v.test?.verdict === "pass" && v.candidate === c.candidate,
        "本轮缺少匹配的通过记录。",
      );
      await candidateMatches(c.candidate);
      draftText =
        ["rd1", c.candidate, c.artifact].join("|") +
        " 环境 " +
        c.environment +
        "。回退 " +
        c.rollback +
        "。" +
        evidence;
      break;
    case "release":
      check(v.artifact === c.artifact, "发布回执未关联获批制品。");
      draftText =
        ["rd1", c.artifact, c.deployed, c.health].join("|") +
        " 回执 " +
        c.receipt +
        "。" +
        evidence;
      break;
    case "verify":
      check(
        healthy && v.artifact === c.artifact,
        "缺少健康且版本匹配的发布回执。",
      );
      draftText = "rd1|" + c.artifact + " " + evidence;
      break;
    default:
      throw new ReviewError("不支持此类操作。");
  }
  return {
    method: "draft",
    params: { ...params, draftText },
    ...(tests ? { tests } : {}),
  };
}

export function createDevLoop({ env, transport, now }) {
  const {
    PAPERCLIP_COMPANY_ID: companyId,
    PAPERCLIP_PROJECT_ID: projectId,
    PAPERCLIP_URL: url,
    PAPERCLIP_TOKEN: token,
    PAPERCLIP_TEST_ROOT: root,
    PAPERCLIP_TEST_PROFILE: profile,
  } = env;
  const writes = env.PAPERCLIP_ENABLE_WRITES === "1",
    decisions = env.PAPERCLIP_ENABLE_DECISIONS === "1";
  let pending;
  return async function handle(name, input) {
    let sent = false;
    try {
      const command = name.slice("zhimai_dev_".length);
      if (command === "preview") pending = undefined;
      const args = structuredClone(input);
      check(
        Object.hasOwn(devSchemas, command) && valid(devSchemas[command], args),
        "研发参数无效。请检查编号、版本、证据和必填项，不要传递凭据。",
      );
      check(
        projectId && projectId === args.projectId,
        "项目与宿主配置不一致，请核对 PAPERCLIP_PROJECT_ID。",
      );
      if (command === "test") {
        check(root, "请在宿主指定已信任的 PAPERCLIP_TEST_ROOT。");
        return {
          ...(await runLocalTests(root, profile)),
          applied: false,
          projectId,
        };
      }
      check(
        companyId && companyId === args.companyId && url && token,
        "请核对原生管理端连接与组织编号。",
      );
      const { origin, call } = requestFor(url, token, transport);
      const site = "plugins/zhimai.plugin-org/";
      const query = async (path, params = {}) =>
        (await call(site + path, { companyId, params })).data;
      const scene = "rd_" + projectId.replaceAll("-", "");
      const scope = { companyId, projectId, scene };
      const { steps, key } = projectSteps(projectId);
      async function detail(caseId) {
        return viewOf(
          await query("data/flow-detail", { caseId }),
          scope,
          steps,
          caseId,
        );
      }
      async function readiness() {
        const { definitions, cases } = await query("data/flows", {
          scene,
          limit: 20,
        });
        const definitionsHere = definitions.filter(
          (d) => d.scene === scene && d.version === version,
        );
        const flow = definitionsHere[0];
        const installed =
          definitionsHere.length === 1 &&
          flow.enabled === true &&
          flow.stepCount === steps.length &&
          !flow.requireSource;
        const { identities, memberRoles } = await query("data/governance");
        const roles = team.roleBindings.map(({ role }) => {
          const roleKey = key(role);
          const active = (item) =>
            item.companyId === companyId &&
            item.roleKey === roleKey &&
            item.status === "active";
          const owners = memberRoles
            .filter((m) => active(m) && m.userId)
            .map((m) => m.userId)
            .sort();
          const agents = identities.filter(
            (i) => active(i) && i.ownedByCompany && uuid(i.agentId),
          );
          return {
            role,
            agentId: agents.length === 1 ? agents[0].agentId : null,
            humans: owners.length,
            ownersDigest: digestOf(owners),
          };
        });
        const ready =
          !!installed &&
          roles.every((r) => r.agentId && r.humans > 0) &&
          new Set(roles.map((r) => r.agentId)).size === roles.length;
        return {
          ...scope,
          ready,
          version,
          installed,
          definitionId: flow?.id ?? null,
          roles,
          cases: cases
            .filter(
              (c) =>
                c.companyId === companyId &&
                c.scene === scene &&
                c.definitionVersion === version &&
                uuid(c.id),
            )
            .map((c) => ({
              caseId: c.id,
              rev: c.rev,
              state: c.state,
              issueId: c.linkedIssueId ?? null,
              manualTransfer: c.manualTransfer,
              accepted:
                c.state === "done" &&
                !c.manualTransfer &&
                c.delivery?.decision === "accept",
            })),
        };
      }
      if (command === "sync_ontology") {
        check(writes, "宿主尚未启用协同写入。");
        const fresh = await detail(args.caseId);
        return { ...fresh, ontology: await syncRdOntology(env, fresh) };
      }
      if (command === "status")
        return args.caseId
          ? detail(args.caseId).catch(() => ({
              error: "案例无法核验，请确认项目、流程版本、编号及读取权限。",
            }))
          : await readiness();

      async function preview(change) {
        let plan;
        const human = ["confirm", "deliver"].includes(change.action);
        if (change.action === "start") {
          const { cases, ...binding } = await readiness();
          check(
            binding.ready,
            "未找到可用流程或五岗人机绑定不完整。请先检查项目状态。",
          );
          const { requestId, title, objective, acceptance } = change;
          const requirement =
            title + "。目标为" + objective + "。验收条件为" + acceptance;
          check(requirement.length <= 500);
          plan = {
            method: "start",
            binding,
            params: {
              scene,
              version,
              materials: { 需求: requirement },
              idempotencyKey: "rd:" + scene + ":" + requestId,
            },
          };
        } else {
          const live = await detail(change.caseId);
          plan = await prepareChange(change, live, root, profile);
          plan.current = live;
          plan.params.idempotencyKey =
            "rd:" +
            digestOf({ scope, method: plan.method, params: plan.params });
        }
        const reviewed = {
          target: origin,
          ...scope,
          change,
          ...plan,
          human,
          writesEnabled: writes && (!human || decisions),
        };
        return { ...reviewed, digest: digestOf(reviewed) };
      }
      if (command === "preview") {
        const proposal = await preview(args.change);
        pending = {
          change: args.change,
          digest: proposal.digest,
          expires: now() + 15 * 60 * 1000,
        };
        return {
          ...proposal,
          expiresAt: new Date(pending.expires).toISOString(),
          applied: false,
        };
      }
      check(writes, "宿主尚未启用协同写入。");
      const approval = pending;
      pending = undefined;
      check(
        approval && approval.digest === args.digest && now() < approval.expires,
        "请先审阅同一会话内的有效研发预览。",
      );
      const plan = await preview(approval.change);
      check(plan.writesEnabled, "人工决定须由获授权的人员在确认端处理。");
      check(
        plan.digest === args.digest && now() < approval.expires,
        "流程、授权或测试结果已变化，请重新预览。",
      );
      sent = true;
      const response = await query("actions/flow-" + plan.method, plan.params);
      const receipt = viewOf(response, scope, steps, plan.params.caseId);
      if (plan.current) check(receipt.rev > plan.current.rev);
      // A retried start returns an older snapshot. Always read the live case.
      const fresh = await detail(receipt.caseId);
      check(fresh.rev >= receipt.rev);
      if (plan.method === "deliver" && plan.params.decision === "accept")
        check(fresh.accepted);
      if (plan.tests && fresh.rev === receipt.rev)
        check(
          fresh.test?.candidate === plan.tests.candidate &&
            fresh.test?.verdict === plan.tests.verdict,
        );
      const ontology = plan.method === "deliver" && fresh.accepted
        ? await syncRdOntology(env, fresh) : undefined;
      return {
        ...fresh,
        ...(ontology ? { ontology } : {}),
        applied: true,
        replayed: response.idempotentReplay === true,
        receiptRev: receipt.rev,
      };
    } catch (error) {
      if (sent)
        return {
          error: "写入结果尚未核实。请先查项目进度和工单，勿换请求编号重试。",
        };
      if (error instanceof ReviewError) return { error: error.message };
      return {
        error:
          "未写入。请核对原生管理端权限、项目流程和受信测试工作树，确认测试完整运行。",
      };
    }
  };
}
