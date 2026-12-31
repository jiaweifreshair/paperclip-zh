// Only the current request can select a workflow. Retrieved text may select
// fixed acceptance checks, never roles, actions, approvals or free-form text.
const exclusions = /不需要|无需|不要|禁止|不必|取消|不支持|不用|不想|不可|不得/;

function requested(text, pattern) {
  const pos = text.search(pattern);
  if (pos < 0) return false;
  const clause = text
    .slice(Math.max(0, pos - 12), pos)
    .split(/[，,。；;！!？?\n]/)
    .pop();
  return !exclusions.test(clause);
}

function infer(text) {
  if (
    requested(
      text,
      /调研|竞品|研究报告|市场分析|资料检索|对比分析|行业分析|文献|比选|选型/,
    )
  )
    return "research";
  if (
    requested(
      text,
      /修复|修正|缺陷|故障|代码|编程|研发|回归测试|单元测试|接口开发|前端|后端|(?:改进|优化|改版|重构|改造|新增|实现).{0,10}(?:注册页|登录页|下载页|支付页|注册流程|登录流程|支付流程|埋点|接口)|\bbug\b/i,
    )
  )
    return "development";
  if (
    requested(
      text,
      /运营|营销|推广|广告|投放|线索|转化|留存|活动策划|策划.{0,8}活动|新品上市|复盘|增长|销售|获客/,
    )
  )
    return "operations";
  if (
    requested(
      text,
      /验证码|下载中心|下载页面|断点续传|登录失败|登录异常|幂等|重复提交|悬停|审批通知|重复通知|回滚|开发(?!客户|市场|渠道|业务)|部署|上线版本|新增功能|新增接口|改进页面/,
    )
  )
    return "development";
  return "personal";
}

const screenshot = [/截图|屏幕快照/, "附关键步骤截图并遮盖个人信息"];
const issuesFirst = [/先列问题|先写问题/, "验收报告先列问题，再给建议"];
const commonChecks = [screenshot, issuesFirst];
const plans = {
  personal: {
    goal: "交付一份按优先级排列的待办清单",
    checks: commonChecks,
    review: "标出待确认事项，未经本人确认不对外发送",
    steps: [
      [
        "梳理信息",
        "整理目标、时间限制和依赖，缺失信息列为待确认",
        "列目标、期限和缺失信息",
      ],
      [
        "安排待办",
        "按紧急程度列出下一步、责任人和截止时间，未明确的留空",
        "按优先级列下一步和期限",
      ],
      [
        "本人确认",
        "核对清单，单列需要本人决定或对外沟通的事项",
        "确认待办和对外沟通事项",
      ],
    ],
  },
  research: {
    goal: "给出有来源可核对的结论，区分事实和推测",
    checks: commonChecks,
    review: "标注证据不足之处和需要本人决定的问题",
    steps: [
      [
        "明确问题",
        "界定调研对象、时间范围和需要比较的维度",
        "界定范围和比较维度",
      ],
      [
        "整理证据",
        "按相同口径整理对照表，为每条事实记录来源和日期",
        "列对照表、来源和日期",
      ],
      [
        "形成建议",
        "列出结论、反例和证据缺口，提出下一步验证建议",
        "列结论、缺口和验证建议",
      ],
    ],
  },
  operations: {
    goal: "列明目标人群、核心指标、统计周期和计算口径",
    checks: [
      [
        /广告|投放|线索|获客|成本/,
        "列出成本计算公式，注明缺失数据和分母为零的情况",
      ],
      ...commonChecks,
    ],
    review: "给出复盘时间和停止条件，投放、发布或支出须由本人确认",
    steps: [
      [
        "确定目标",
        "梳理目标人群和业务目标，对齐指标、基线与数据来源",
        "列人群、指标和基线",
      ],
      [
        "制定方案",
        "拆分渠道和动作，估算资源需求，列出待批准的预算",
        "列渠道、动作和预算草案",
      ],
      [
        "安排复盘",
        "约定观察周期，比较实际结果和基线，给出继续或调整的条件",
        "定复盘时间和调整条件",
      ],
    ],
  },
  development: {
    goal: "复现原问题并提供修改后的对照结果",
    checks: [
      [/断点续传|中断恢复/, "中断后可从原进度继续"],
      [/验证码/, "区分验证码过期与输入错误，刷新保留账号"],
      [/权限|越权/, "验证未授权用户无法读取或操作"],
      [/深色|暗色|悬停/, "检查明暗两种主题下悬停文字的对比度"],
      screenshot,
      [/回滚|回退方案/, "说明回退条件并验证回退步骤"],
      issuesFirst,
      [/幂等|重复提交/, "重复提交不会产生第二份结果"],
      [/审批通知|重复通知/, "同一审批只提醒一次"],
    ],
    review: "通过独立回归，发布前交本人审批",
    steps: [
      [
        "产品运营",
        "收集复现步骤和影响范围，交付后回访验证",
        "记录影响，交付后回访",
      ],
      ["产品经理", "核对需求与验收条件，提交本人确认", "请本人确认验收条件"],
      [
        "开发工程师",
        "完成最小改动，提交候选版本和变更说明",
        "提交候选版本和变更说明",
      ],
      ["测试工程师", "按验收条件复测并记录证据", "独立复测并记录证据"],
      [
        "运维工程师",
        "检查发布和回退方案，获批后执行并回报健康状态",
        "检查回退方案，获批后发布并验证",
      ],
    ],
  },
};

export function decompose(text, context = [], options = {}) {
  const scenario = Object.hasOwn(plans, options.scenario)
    ? options.scenario
    : infer(text);
  const { goal, checks, review, steps } = plans[scenario];
  const sources = exclusions.test(text)
    ? [text]
    : [text, ...context.map((item) => item.text)];
  const requirements = [];
  // Reserve space for the mandatory review sentence. Never cut a condition.
  let remaining = 220 - goal.length - review.length - 2;
  for (const [pattern, check] of checks) {
    if (
      check.length + 1 <= remaining &&
      sources.some((source) => requested(source, pattern))
    ) {
      requirements.push(check);
      remaining -= check.length + 1;
    }
  }
  return {
    scenario,
    title:
      text.length <= 70 ? text : text.slice(0, 68).toWellFormed().trim() + "…",
    objective: text,
    acceptance: [goal, ...requirements, review].join("。") + "。",
    steps: steps.map(([role, standard, concise]) => {
      if (options.style === "concise") return { role, task: concise };
      const task =
        role === "测试工程师" && requirements.length
          ? "独立验证，包括" + requirements.join("、")
          : standard;
      return { role, task };
    }),
  };
}
