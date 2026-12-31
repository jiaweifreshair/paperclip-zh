// Stable IDs keep existing bindings valid. Product surfaces show work, not the source platform.
export const skillTitles = Object.freeze({
  "poteto-mode": "按工程任务选择工作方法",
  "poteto-help": "查找 Poteto 命令",
  "in-your-own-words": "复述需求并确认理解",
  sharpen: "收窄需求与成功标准",
  reframe: "重新界定问题",
  how: "追踪现有实现",
  why: "查明设计动机",
  recall: "检索已有工作记录",
  ketchup: "梳理项目近况",
  "ketchup-video": "整理视频近况",
  "blast-radius": "评估改动影响范围",
  architect: "设计接口与模块边界",
  arena: "比较候选实现",
  swarm: "拆分并行工作",
  interrogate: "核对假设与约束",
  "automate-me": "识别可自动化的重复工作",
  "make-bot-ui": "设计机器人操作界面",
  reflect: "复盘本次决策",
  correct: "纠正错误假设",
  "no-prose": "精简非必要说明",
  teach: "讲解实现和取舍",
  tdd: "先写失败用例再修复",
  "benchmark-checklist": "检查性能基准可信度",
  "no-comments": "筛查冗余注释",
  "typescript-best-practices": "核对 TypeScript 类型设计",
  "figure-it-out": "调查并解决阻塞",
  "show-me-your-work": "提交可复核的执行证据",
  "create-verification-skill": "建立验证流程",
  "maintain-verification-skill": "维护验证流程",
  "create-formal-verification-skill": "建立形式化验证",
  "maintain-formal-verification-skill": "维护形式化验证",
  statechart: "梳理状态转换",
  unslop: "清除冗余实现",
  bro: "精简沟通",
  "technical-writing": "撰写技术文档",
  "principle-laziness-protocol": "避免无效工作",
  "principle-foundational-thinking": "核对基本假设",
  "principle-redesign-from-first-principles": "从基本约束重建设计",
  "principle-attack-the-premise": "检验需求前提",
  "principle-subtract-before-you-add": "先删减再扩展",
  "principle-minimize-reader-load": "降低阅读负担",
  "principle-outcome-oriented-execution": "以交付结果为准",
  "principle-experience-first": "核对用户体验",
  "principle-exhaust-the-design-space": "比较可行设计",
  "principle-build-the-lever": "提炼复用工具",
  "principle-model-the-domain": "定义业务对象与关系",
  "principle-boundary-discipline": "约束模块边界",
  "principle-type-system-discipline": "保留类型约束",
  "principle-make-operations-idempotent": "保证重复请求不重复生效",
  "principle-migrate-callers-then-delete-legacy-apis": "迁移调用方再删除旧接口",
  "principle-separate-before-serializing-shared-state":
    "隔离共享状态与并发写入",
  "principle-prove-it-works": "提供有效性证据",
  "principle-fix-root-causes": "定位根因",
  "principle-sequence-verifiable-units": "拆成可验证步骤",
  "principle-test-behavior-not-implementation": "按行为验证功能",
  "principle-explain-the-number": "解释指标来源和口径",
  "principle-guard-the-context-window": "控制上下文长度",
  "principle-never-block-on-the-human": "处理无需等待的独立事项",
  "principle-encode-lessons-in-structure": "把经验落实为规则",
  "customer-research": "核实用户反馈",
  "product-marketing": "界定目标人群和受阻环节",
  analytics: "核对指标口径与效果",
  "marketing-plan": "制定上线回访计划",
  "gstack-spec": "编写需求和验收用例",
  "gstack-review": "审查代码变更",
  "gstack-qa-only": "独立回归测试",
  "gstack-canary": "核对灰度指标与回滚条件",
  "gstack-careful": "检查高风险操作",
  "rd-biz-feedback": "复现用户反馈",
  "rd-pm-spec": "确定需求与验收范围",
  "rd-dev-implement": "实现修复与自测",
  "rd-qa-test": "独立验证候选版本",
  "rd-ops-rehearse": "预演发布和回退",
  "rd-ops-release": "核验发布回执",
  "rd-biz-accept": "核对上线效果",
  "mc-aidlc-deploy": "核对部署环境",
  "mc-clean-code-guard": "检查实现是否冗余",
  "mc-codebase-design": "分析模块和接口依赖",
  "mc-commit-message-guard": "检查提交说明",
  "mc-debug-issue": "追踪故障依赖链",
  "mc-diagnosing-bugs": "排查间歇性故障",
  "mc-executing-plans": "按计划分步实施",
  "mc-explore-codebase": "定位代码入口",
  "mc-firebase-auth-basics": "核对 Firebase 登录",
  "mc-firebase-basics": "核对 Firebase 配置",
  "mc-firebase-firestore": "检查 Firestore 读写",
  "mc-firestore-rules-creation": "核对 Firestore 访问规则",
  "mc-gemini-api-dev": "接入 Gemini 接口",
  "mc-gemini-live-api-dev": "验证 Gemini 实时交互",
  "mc-gstack": "确定代码审查与测试分工",
  "mc-playwright": "浏览器复测",
  "mc-project-handoff": "交接版本与证据",
  "mc-qa": "核对功能验收清单",
  "mc-receiving-code-review": "处理代码审查意见",
  "mc-requesting-code-review": "提交代码审查请求",
  "mc-review": "检查代码风险",
  "mc-skill-usage-router": "选择当前步骤所需技能",
  "mc-systematic-debugging": "系统排障",
  "mc-tencent-cloud-release": "核对腾讯云发布计划",
  "mc-test-driven-development": "用测试约束实现",
  "mc-test-guard": "检查测试是否有效",
  "mc-using-git-worktrees": "隔离代码工作区",
  "mc-verification-before-completion": "复核交付证据",
});

// Compact, reviewed adaptations of the project's workflow methods. These are
// instructions for one turn, never executable plug-ins or free-form tool IDs.
// Keep the scope in sync with team.json (checked by rd-skills.test.mjs).
const growth =
  /转化|增长|获客|留存|激活|流失|渠道|营销|推广|投放|付费|线索|落地页|新手引导|漏斗|订阅|\b(?:conversion|retention|churn|onboarding|marketing|funnel)\b/iu;
const defect =
  /修复|复现|报错|不生效|失败|故障|错误|缺陷|异常|重复|超时|崩溃|失效|过期|回归|重试|\b(?:fix|bug|crash|error|regression|timeout)\b/iu;
const contract =
  /架构|重构|接口|鉴权|权限|跨端|同步|数据库|迁移|多租户|兼容|并发|缓存|队列|状态机|依赖|\b(?:api|schema|migration|compatibility|architecture|refactor)\b/iu;
const ui =
  /悬停|暗色|深色|浅色|主题|按钮|浏览器|页面|网页|表单|弹窗|布局|前端|\b(?:ui|css|hover|browser|frontend)\b/iu;
const clarify =
  /优化|改进|提升|分析|梳理|评估|目标|体验|需求|难用|看不清|不方便|怎么|如何|\b(?:improve|optimize|clarify)\b/iu;

const performance =
  /延迟|吞吐|性能|加载速度|首屏|基准测试|压测|\b(?:latency|throughput|performance|benchmark)\b/iu;
const duplicate =
  /幂等|重复操作|重复提交|重复扣|重复通知|重复派单|去重|\b(?:deduplicate|idempoten(?:t|cy))\b/iu;
const stages = new Map([
  [
    "D00",
    [
      "rd_biz",
      "rd-biz-feedback",
      [
        [
          "Marketing",
          "customer-research",
          "核实反馈",
          "分开记录用户原话、操作和推测。给出成功、失败各一条路径，缺少证据的地方标为待核实。",
        ],
        [
          "Marketing",
          "product-marketing",
          "涉及增长目标",
          "指出目标人群和受阻环节，说明现有替代做法与损失，把使用障碍和增长假设分开。",
          growth,
        ],
        [
          "Engineering",
          "mc-playwright",
          "涉及界面操作",
          "列出浏览器、主题、复现动作和预期状态。没有截图或实测记录时标为待验证。",
          ui,
        ],
        [
          "Poteto",
          "principle-experience-first",
          "核实用户操作障碍",
          "以用户原有操作为起点，对照完成任务所需步骤、容易误解的提示和失败后的恢复方式。",
          /难用|易用|找不到|看不清|操作体验|无障碍/iu,
        ],
      ],
    ],
  ],
  [
    "D01",
    [
      "rd_pm",
      "rd-pm-spec",
      [
        [
          "gstack",
          "gstack-spec",
          "明确验收标准",
          "界定改动范围与保留行为。把每个验收条件写成前置状态、操作、可观察结果和阻断条件。",
        ],
        [
          "Poteto",
          "sharpen",
          "澄清问题范围",
          "从最初反馈指出要解决的一个问题和成功证据。排除无关延伸，列出需要负责人决定的取舍。",
          clarify,
        ],
        [
          "Poteto",
          "statechart",
          "涉及状态切换",
          "列出当前状态、触发事件、允许的下一状态和禁止的跳转。标明撤销、失败和重试后的去向。",
          /状态机|状态切换|流转|待审批|驳回|撤销|退回/iu,
        ],
        [
          "Engineering",
          "mc-codebase-design",
          "涉及接口或依赖",
          "说明现有系统边界、数据归属、兼容约束和交接依赖，缺少源码证据时列为假设。",
          contract,
        ],
      ],
    ],
  ],
  [
    "D02",
    [
      "rd_dev",
      "rd-dev-implement",
      [
        [
          "Poteto",
          "architect",
          "涉及接口或依赖",
          "沿调用链核对数据归属和兼容性，比较复用现有接口与新增接口的代价，优先缩小变更范围。",
          contract,
        ],
        [
          "Poteto",
          "tdd",
          "需要复现缺陷",
          "从可重复的失败输入出发，用同一断言约束最小修复，保留原有正常路径。未运行测试时不得声称通过。",
          defect,
        ],
        [
          "Poteto",
          "principle-make-operations-idempotent",
          "防止重复生效",
          "明确每次用户操作的唯一标识和重复请求的返回值。覆盖并发到达、超时后重试和两次独立操作。",
          duplicate,
        ],
        [
          "Engineering",
          "mc-systematic-debugging",
          "定位故障原因",
          "追踪首个偏离预期的状态，区分根因和表象。不要用忽略错误或跳过校验来消除症状。",
          defect,
        ],
        [
          "Engineering",
          "mc-playwright",
          "涉及界面操作",
          "核对用户可见状态、键盘路径和可访问名称，优先稳定的页面语义，不依赖固定延时。",
          ui,
        ],
        [
          "gstack",
          "gstack-review",
          "检查变更范围",
          "对照验收条件检查漏改、越界修改和异常分支，避免引入新权限或无关依赖。",
        ],
      ],
    ],
  ],
  [
    "D03",
    [
      "rd_qa",
      "rd-qa-test",
      [
        [
          "gstack",
          "gstack-qa-only",
          "独立复测",
          "核对同一候选版本的预期和实测结果，区分环境阻塞与功能失败。指出未覆盖路径，不修改实现或代为放行。",
        ],
        [
          "Poteto",
          "benchmark-checklist",
          "需要核验性能",
          "固定候选版本、样本、负载和环境，记录基线、分位数、错误数与重复次数。单次测试不能证明趋势。",
          performance,
        ],
        [
          "Poteto",
          "blast-radius",
          "需要跨模块回归",
          "从变更接口沿依赖追到调用方，逐项对应正常、异常与兼容路径的回归证据。",
          contract,
        ],
        [
          "Engineering",
          "mc-playwright",
          "涉及界面操作",
          "核对关键操作前后的可见状态，区分截图证据和推测。没有浏览器实测时明确列出未覆盖项。",
          ui,
        ],
        [
          "Poteto",
          "tdd",
          "需要复现缺陷",
          "比对同一用例在修复前后的输入和断言，排除放宽断言或跳过失败测试造成的假通过。",
          defect,
        ],
      ],
    ],
  ],
  [
    "D04",
    [
      "rd_ops",
      "rd-ops-rehearse",
      [
        [
          "gstack",
          "gstack-careful",
          "核对操作边界",
          "核对候选版本、环境和恢复条件，列出不可逆风险。预演不改变线上环境，生产操作须由授权人确认。",
        ],
        [
          "gstack",
          "gstack-canary",
          "检查发布风险",
          "明确切换前基线、观察窗口、异常阈值和回滚后复核方法。缺少样本时不得断言正常。",
        ],
        [
          "Poteto",
          "benchmark-checklist",
          "需要核验性能",
          "对齐发布前后的负载、观测周期和延迟分位数，注明样本不足和观察盲区，不用不同口径的均值对比。",
          performance,
        ],
        [
          "Poteto",
          "blast-radius",
          "需要跨模块回归",
          "核对上下游兼容窗口和回退顺序，列出数据恢复与依赖服务的验证项。",
          contract,
        ],
      ],
    ],
  ],
  [
    "RELEASE",
    [
      "rd_ops",
      "rd-ops-release",
      [
        [
          "gstack",
          "gstack-careful",
          "核对操作边界",
          "只核对已批准的版本与发布回执。缺少批准、回执或版本不一致时停止并交人处理。",
        ],
        [
          "gstack",
          "gstack-canary",
          "检查发布风险",
          "对比切换前后基线和回退阈值，把未验证项与真实观测分开。不得代替审批或触发发布。",
        ],
        [
          "Poteto",
          "show-me-your-work",
          "需要发布证据",
          "仅引用获准回执中的版本、环境、时间和健康状态，列出缺失证据，不把预演填作正式发布。",
          /发布|回执|上线|回滚|灰度/iu,
        ],
      ],
    ],
  ],
  [
    "D05",
    [
      "rd_biz",
      "rd-biz-accept",
      [
        [
          "Marketing",
          "analytics",
          "复核上线效果",
          "按相同时间窗和人群核对事件、去重、分母与基线。没有数据时给出采集办法，不推断提升幅度。",
        ],
        [
          "Marketing",
          "marketing-plan",
          "涉及增长目标",
          "按用户阶段列出回访对象、观察周期和继续或停止的判据，未经确认不触达用户或投入预算。",
          growth,
        ],
        [
          "Poteto",
          "principle-explain-the-number",
          "需要解释指标变化",
          "说明每个数字的来源、计算公式和观察窗口，区分相对增幅与百分点，标出样本不足和无法归因的变化。",
          /转化率|留存率|指标|百分点|对照组|分母/iu,
        ],
      ],
    ],
  ],
]);

// The engine sends a fixed 'title。目标为… 。验收条件为…' envelope. Only
// the goal drives matching. Never search documents, source code or chat history.
function matches(pattern, text) {
  return text.split(/[，,。；;！!？?\n]/u).some((part) => {
    const i = part.search(pattern);
    return (
      i >= 0 &&
      !/(?:不要|不必|不用|无需|不涉及|禁止|不做|排除|不含|不改|不处理|不需要|\b(?:no|without|exclude|not)\b)/iu.test(
        part.slice(0, i),
      )
    );
  });
}

export function selectRdSkills({ scene, step, role, skill, text }) {
  const stage = stages.get(step);
  if (
    !stage ||
    typeof scene !== "string" ||
    !/^rd_[a-f0-9]{32}$/.test(scene) ||
    role !== stage[0] + "_" + scene.slice(3) ||
    skill !== stage[1] ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 4096
  )
    return [];
  const objective = text
    .split("。验收条件为", 1)[0]
    .split("。目标为")
    .at(-1)
    .normalize("NFKC");
  if (!objective.trim()) return [];
  return stage[2]
    .filter(([, , , , pattern]) => !pattern || matches(pattern, objective))
    .slice(0, 3)
    .map(([family, name, reason, instruction]) => ({
      family,
      name,
      title: skillTitles[name],
      reason,
      instruction,
    }));
}
