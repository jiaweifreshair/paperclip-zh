import { createHash } from "node:crypto";
import {
  projectSteps,
  team,
} from "../../../deploy/zhimai-iteration/workflow.mjs";
import {
  devSchemas,
  valid,
} from "../../../deploy/zhimai-iteration/dev-schema.mjs";
import { selectRdSkills } from "../../../packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs";
import { check, UserError } from "../services/collaboration/errors.mjs";

const uuid = (id) => valid(devSchemas.status.properties.projectId, id);
const version = team.templateVersion;

// Show a read-only estimate, including for a draft in personal space.
// Only the three reviewed fields below can enter the team case. The agent
// recomputes its own selection from the current authorized step.
export function previewRdSkills(projectId, text) {
  const suffix = projectId.replaceAll("-", "");
  return team.stages.map(({ role, step, skill }) => ({
    step,
    role: team.roleBindings.find((entry) => entry.role === role).displayName,
    skills: selectRdSkills({
      scene: "rd_" + suffix,
      step,
      role: role + "_" + suffix,
      skill,
      text,
    }).map(({ family, name, title, reason }) => ({
      family,
      name,
      title,
      reason,
    })),
  }));
}

// call is bound by the host to this request's authenticated board session.
// The host also enforces the Jeecg collaboration_rules exclusion on flow-start.
// No bearer token, actor override, decision or arbitrary plugin action is accepted.
export function createAssistantFlow({ call, companyId, userId, projectId }) {
  const scope = { companyId, projectId };
  const plugin = async (path, params = {}) =>
    (await call("plugins/zhimai.plugin-org/" + path, { companyId, params }))
      .data;

  async function binding() {
    if (
      !valid(devSchemas.status, scope) ||
      typeof userId !== "string" ||
      !userId.trim() ||
      userId !== userId.trim()
    )
      return null;
    try {
      const project = await call("projects/" + projectId);
      if (
        project.id !== projectId ||
        project.companyId !== companyId ||
        project.archivedAt !== null ||
        project.pausedAt != null ||
        !["backlog", "planned", "in_progress"].includes(project.status)
      )
        return null;

      const scene = "rd_" + projectId.replaceAll("-", "");
      const { steps, roles } = projectSteps(projectId);
      if (Object.keys(roles).length !== 5) return null;
      const { definitions } = await plugin("data/flows", { scene, limit: 1 });
      const matches = definitions.filter(
        (d) => d.scene === scene && d.version === version,
      );
      const def = matches[0];
      if (
        matches.length !== 1 ||
        !uuid(def.id) ||
        (def.companyId !== undefined && def.companyId !== companyId) ||
        def.enabled !== true ||
        def.requireSource !== false ||
        def.stepCount !== steps.length ||
        def.ganglion
      )
        return null;

      const { admins, memberRoles, identities } =
        await plugin("data/governance");
      const active = (row) =>
        row.companyId === companyId && row.status === "active";
      const owners = memberRoles.filter(
        (row) =>
          active(row) &&
          Object.hasOwn(roles, row.roleKey) &&
          typeof row.userId === "string" &&
          row.userId.trim(),
      );
      if (
        !admins.some((row) => active(row) && row.userId === userId) &&
        !owners.some((row) => row.userId === userId)
      )
        return null;
      const assigned = new Set();
      for (const role of Object.keys(roles)) {
        const entries = identities.filter(
          (row) => active(row) && row.roleKey === role,
        );
        if (
          !owners.some((row) => row.roleKey === role) ||
          entries.length !== 1 ||
          entries[0].ownedByCompany !== true ||
          !uuid(entries[0].agentId) ||
          assigned.has(entries[0].agentId)
        )
          return null;
        assigned.add(entries[0].agentId);
      }
      return { scene, steps, definitionId: def.id };
    } catch {
      // Do not surface native errors or directory data to the assistant.
      return null;
    }
  }

  function verify({ case: row, currentStep }, config) {
    check(
      uuid(row.id) &&
        uuid(row.linkedIssueId) &&
        row.companyId === companyId &&
        row.scene === config.scene &&
        row.definitionId === config.definitionId &&
        row.definitionVersion === version &&
        Number.isSafeInteger(row.rev) &&
        row.rev > 0,
    );
    if (row.state === "done" || row.state === "stopped") {
      check(currentStep === null);
      return null;
    }
    const expected = config.steps[row.nextIndex];
    check(
      Number.isInteger(row.nextIndex) &&
        expected &&
        currentStep?.code === expected.code &&
        currentStep.role === expected.role &&
        currentStep.mode === expected.mode &&
        (row.state === "need" ||
          row.state ===
            (expected.mode === "draft" ? "draft_pending" : "review")),
    );
    return expected.code;
  }

  async function start(input) {
    const change = { ...input, action: "start" };
    check(
      input &&
        !Object.hasOwn(input, "action") &&
        valid(devSchemas.preview, { ...scope, change }),
      "请核对需求标题、目标、验收条件和请求编号，移除敏感信息。",
      422,
    );
    const { requestId, title, objective, acceptance } = change;
    const requirement =
      title + "。目标为" + objective + "。验收条件为" + acceptance;
    check(
      requirement.length <= 500 &&
        !/(?<![0-9A-Za-z])1[3-9]\d{9}(?![0-9A-Za-z])|\b\d{16,19}\b|\b(?:ghp_|github_pat_|xox[baprs]-)\S+/i.test(
          requirement.normalize("NFKC"),
        ),
      "请缩短需求并移除个人信息或凭据。",
      422,
    );
    const config = await binding();
    check(config, "请检查项目访问权限、研发流程和五个岗位的人机绑定。", 403);
    // The native engine scopes keys by company, but not by the board principal.
    // Keep the same key for amended payloads so the engine rejects conflicting retries.
    const key = createHash("sha256")
      .update(JSON.stringify([userId, requestId]))
      .digest("hex");
    try {
      const receipt = await plugin("actions/flow-start", {
        scene: config.scene,
        version,
        materials: { 需求: requirement },
        idempotencyKey: "rd:" + config.scene + ":assistant:" + key,
      });
      verify(receipt, config);
      const { id: caseId, linkedIssueId: issueId, rev } = receipt.case;
      // A replay can carry the original snapshot. Always read the live case.
      const live = await plugin("data/flow-detail", { caseId });
      const step = verify(live, config);
      check(
        live.case.id === caseId &&
          live.case.linkedIssueId === issueId &&
          live.case.rev >= rev,
      );
      return { issueId, caseId, step };
    } catch {
      throw new UserError(
        502,
        "暂时无法核实流程是否已创建。请保留原请求编号和内容，先核对项目进度，避免重复派单。",
      );
    }
  }

  return { ready: async () => Boolean(await binding()), start };
}
