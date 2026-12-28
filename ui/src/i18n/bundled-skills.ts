import { currentLanguage } from "./workbench";

// Apply only to the built-in skill catalog. Never rewrite installed or edited skill documents.
const labels: Record<string, [string, string]> = {
  agentmail: ["任务邮箱", "读取分配的邮件任务，按要求发送或回复，并检查投递情况。"],
  complain: ["问题反馈", "记录使用工具或执行任务时遇到的问题，保留原始反馈。"],
  "first-task": ["首次任务", "明确目标和验收标准，规划分工，再按确认的计划执行。"],
  paperclip: ["任务协作", "读取任务、提交成果、报告进度，协调委派、审批和定时工作。"],
  "paperclip-board": ["组织管理助手", "通过对话完成组织配置、神经元管理、任务跟踪和费用查询。"],
  "paperclip-converting-plans-to-tasks": ["计划拆分", "将已确认的计划拆成任务，并明确负责人和交付要求。"],
  "paperclip-create-agent": ["创建神经元", "结合组织管理规则配置岗位，准备并提交新建申请。"],
  "paperclip-lite": ["消息协作", "在频道中协调任务，提问并等待回复。"],
  "para-memory-files": ["文件记忆", "按项目、领域、资源和归档整理文件，检索并沉淀工作经验。"],
  slack: ["团队消息", "通过已分配的消息机器人查看对话和协作。"],
  "suggestion-box": ["改进建议", "记录执行过程中发现的具体改进机会。"],
};

export function bundledSkill(slug: string, source?: string | null) {
  if (source !== "Paperclip bundled" || currentLanguage() !== "zh-CN") return;
  return Object.hasOwn(labels, slug) ? labels[slug] : undefined;
}
