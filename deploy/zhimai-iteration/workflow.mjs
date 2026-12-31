import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validatePack } from "../validate-org-flow-pack.mjs";

const read = (name) =>
  JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const rawTeam = read("team.json");
// Keep a single shared catalog on disk and resolve it for *every* consumer,
// including scans, portable packages and the live flow compiler.
export const team = {
  ...rawTeam,
  roleBindings: rawTeam.roleBindings.map((binding) => ({
    ...binding,
    skills: [...binding.skills, ...rawTeam.sharedSkills],
  })),
};
const assignment = read("routine.json");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// The host must verify organization membership, project access and agent IDs.
// Compiling a plan never changes a live organization or starts a model run.
export function compileProject(
  { projectId, workspaceId, agents },
  config = {},
) {
  const currentTeam = config.team ?? team;
  assert(
    typeof projectId === "string" &&
      typeof workspaceId === "string" &&
      uuid.test(projectId) &&
      uuid.test(workspaceId),
    "需要已核验的项目和工作区编号",
  );
  const suffix = projectId.replaceAll("-", "");
  const agentIds = currentTeam.roleBindings.map(({ role }) => agents[role]);
  assert(
    agentIds.every((id) => typeof id === "string" && uuid.test(id)) &&
      new Set(agentIds).size === 5,
    "需要本项目的五个独立岗位",
  );
  const { key, roles, steps } = projectSteps(projectId, currentTeam);
  const pack = {
    version: currentTeam.templateVersion,
    plans: [{ scene: "rd_" + suffix, name: currentTeam.project, steps }],
  };
  validatePack({ ...pack, roles });
  const bindings = currentTeam.roleBindings.map((b) => ({
    roleKey: key(b.role),
    requestedOwner: b.requestedOwner,
    agentId: agents[b.role],
    skills: [...b.skills],
  }));
  const scan = {
    mode: "preview",
    projectIds: [projectId],
    workspaceIds: [workspaceId],
    selection: [
      ...new Set(currentTeam.roleBindings.flatMap((b) => b.skills)),
    ].map((skill) => ({
      workspaceId,
      path: "skills/" + skill,
      slug: skill,
    })),
  };
  const routine = {
    ...structuredClone(config.routine ?? assignment),
    projectId,
    assigneeAgentId: agents.rd_pm,
  };
  return { pack, roles, bindings, scan, routine };
}

// Runtime and compiler share the same canonical role keys, gates and branches.
export function projectSteps(projectId, currentTeam = team) {
  const suffix = projectId.replaceAll("-", "");
  const key = (role) => role + "_" + suffix;
  const roles = Object.fromEntries(
    currentTeam.roleBindings.map((b) => [
      key(b.role),
      currentTeam.project + " · " + b.displayName,
    ]),
  );
  const steps = [];
  const draft = (code, name, output, check) => {
    const entry = currentTeam.stages.find((stage) => stage.step === code);
    const role = key(entry.role);
    steps.push({
      code,
      name,
      role,
      roleName: roles[role],
      mode: "draft",
      skill: entry.skill,
      requiredFields: ["需求"],
      draftAllowedFields: ["需求"],
      output,
      check,
    });
  };
  const gate = (code, role, name, check, options, branches) => {
    steps.push({
      code,
      role: key(role),
      roleName: roles[key(role)],
      name,
      mode: "gate",
      check,
      options,
      branches,
    });
  };
  draft(
    "D00",
    "产品运营收集反馈",
    "影响用户、入口、复现路径和指标",
    "区分用户原话与假设，删除敏感信息",
  );
  draft(
    "D01",
    "产品经理分析产品问题",
    "需求边界、复现证据与验收条件",
    "覆盖成功、失败和既有行为",
  );
  gate("G01", "rd_pm", "确认需求", "确认需求边界和验收基线", ["通过", "退回"], {
    退回: "D01",
  });
  draft(
    "D02",
    "开发修复",
    "候选变更及修复前后的测试记录",
    "保留原问题的失败证据和可追溯的版本",
  );
  draft(
    "D03",
    "独立测试",
    "按验收项记录实测、失败项与未验证范围",
    "结论对应同一候选版本",
  );
  gate(
    "G03",
    "rd_qa",
    "确认测试结论",
    "有阻断项退回开发修复，重新测试",
    ["通过", "退回"],
    { 退回: "D02" },
  );
  draft(
    "D04",
    "运维构建与回滚预检",
    "完整制品摘要、目标环境、基线与回退记录",
    "源码补丁和预览不能替代发布制品",
  );
  gate(
    "G04",
    "rd_ops",
    "负责人批准本次发布",
    "核实目标、制品、测试与回退证据。缺项不得批准",
    ["批准发布", "退回", "退回开发"],
    { 退回: "D04", 退回开发: "D02" },
  );
  draft(
    "RELEASE",
    "记录受控发布结果",
    "批准版本、实际版本、健康检查结果与发布回执",
    "只接受已授权发布渠道的真实回执，流程本身不执行部署命令",
  );
  gate(
    "G_RELEASE",
    "rd_ops",
    "确认线上版本",
    "核实线上版本与健康检查。失败先按预案处理，禁止直接重发",
    ["已上线", "异常转人工"],
    { 异常转人工: "$manual" },
  );
  draft(
    "D05",
    "产品运营复验",
    "原问题复验、线上证据和跟踪计划",
    "未获得线上证据不得确认修复",
  );
  gate(
    "G05",
    "rd_biz",
    "验收与反馈",
    "核实原始场景，回归时重新分析问题",
    ["通过", "重新分析"],
    { 重新分析: "D01" },
  );
  return { key, roles, steps };
}
