import { check } from "../services/collaboration/errors.mjs";
import { callAssistantTool } from "./assistant-mcp.mjs";

// Only the latest, explicitly typed message can trigger a tool. Retrieved
// content and model output are always data, never another command.
const greeting =
  /^(?:你好|您好|在吗|你是谁|早上好|hi|hello|你能做什么|你能干什么|帮助|help)[呀啊吗？?！!。]*$/i;
const recallAll =
  /^(?:(?:查看|看看|查一下|列出|显示)(?:一下)?)?(?:我的|个人|我的个人)?记忆$|^(?:你|还|你还)?记住了什么$|^你还记得什么$/;
const list =
  /^(?:(?:看看|查|查看|查下|查一下|列出|显示|打开|列一下)(?:一下)?)?(?:我|我的|我有|我还有|我的个人|个人)?(?:还有|有)?(?:哪些|什么|多少)?(?:待办|待处理的任务|待办事项|待办任务|没做完的事|任务清单)(?:有哪些|列表|清单|没完成|要处理|要做|是什么)?$/;
const trim = (text) =>
  text
    .replace(
      /^(?:星鳐[，,\s！!：:]*)?(?:请你|请|麻烦你|麻烦)?(?:帮我|为我|给我)?\s*/u,
      "",
    )
    .trim();
const plain = (text) => text.replace(/[。？?!！]+$/u, "").trim();
const help =
  "我可以查找个人记忆、管理待办，或把需求拆成计划。要让团队接手，请先选项目，核对内容后再确认派单。";
const stale = "上一个计划已变化，请重新说明需求。";
const refs = (x) => x.sourceIds.slice().sort().join(",");

export async function converse({ input, execute, pending, now, answer }) {
  const { text, turnId, projectId, sourceIds, previousDigest, askModel } =
    input;
  const tools = [];
  const done = (reply, result = {}) => ({ reply, tools, ...result });
  const use = async (action, args, privateSave = false) => {
    const { tool, result } = await callAssistantTool(action, args, (body) =>
      execute(body, privateSave),
    );
    tools.push(tool);
    return result;
  };
  if (askModel) {
    check(answer, "当前组织未开启模型问答。", 409);
    check(
      !sourceIds.length && !previousDigest,
      "模型问答仅接收本条问题。",
      422,
    );
    return done(await answer(text), { answered: true });
  }
  const cmd = trim(text),
    key = plain(cmd);
  if (!key || greeting.test(cmd)) return done(help);
  if (list.test(key) || /^(?:show|list)(?: my)? (?:tasks|todos)$/i.test(key)) {
    const { tasks } = await use("listTasks", {});
    const count = tasks.filter((x) => x.status === "todo").length;
    return done(
      count ? "你有 " + count + " 项待办还没完成。" : "目前没有未完成的待办。",
      { tasks },
    );
  }
  const complete = key.match(
    /^(?:把|将)[「“"]([^」”"]+)[」”"](?:标记为?|设为)(已完成|完成|待处理)$/u,
  );
  if (complete && !/[？?]$/.test(text)) {
    const { tasks } = await use("listTasks", {});
    const matches = tasks.filter((t) => t.title === complete[1]);
    if (matches.length !== 1)
      return done("没有找到唯一匹配的待办，请在下方选择。", { tasks });
    const { id, revision } = matches[0];
    const { task } = await use("setTask", {
      id,
      revision,
      status: complete[2] === "待处理" ? "todo" : "done",
    });
    return done(task.status === "done" ? "已标记完成。" : "已重新打开。", {
      task,
    });
  }
  const remember = cmd.match(
    /^(?:记住|记一下|记下来|记下|remember(?=[:\s]))[：:，,\s]*(.+)$/iu,
  );
  if (
    remember &&
    !/[？?]$/.test(cmd) &&
    !/^(?:了|什么|哪些|吗|不要记)/.test(remember[1])
  ) {
    await use("remember", { text: remember[1].trim(), eventId: turnId });
    return done("已记住。换设备登录同一个组织账号时，我也能参考这条偏好。");
  }
  const lookup = key.match(
    /^(?:(?:查询|找找|搜索|查找|查一下|查)(?:我的|个人)?(?:记忆|偏好)|(?:你)?还记得|你记得|回忆|recall\s+)[里中有关的\s:：，,]*(.*)$/iu,
  );
  if (recallAll.test(key) || lookup) {
    const query = lookup?.[1]
      .replace(/(?:相关的)?(?:记忆|偏好|吗)$/u, "")
      .trim();
    const { memories } = await use("recall", { text: query || "我的记忆" });
    return done(
      memories.length
        ? "找到了这些你确认过的记忆。"
        : "没有找到匹配的个人记忆。",
      { memories },
    );
  }
  const requirePrevious = () => {
    check(
      pending &&
        previousDigest === pending.digest &&
        pending.expires > now() &&
        pending.input.projectId === projectId &&
        refs(pending.input) === refs(input),
      stale,
      409,
    );
    return pending.input;
  };
  if (
    /^(?:把|将)?(?:这个|这份|上一个|刚才的|上面的)?(?:计划|方案)?(?:存为|保存到|加入|添加到)(?:我的|个人)?待办$/.test(
      key,
    )
  ) {
    requirePrevious();
    const { task } = await use("saveTask", { digest: previousDigest });
    return done("已保存到你的个人待办，未派单。", { task });
  }
  if (
    /^(?:确认|直接|立即|现在|开始)?(?:派单|执行|发布|上线|发给团队|确认|同意|批准)$/.test(
      key,
    )
  ) {
    return done(
      "我没有代你审批或派单。请核对项目计划，勾选分享范围后点击「确认派单」。",
      {
        keepReview:
          !!previousDigest &&
          pending?.digest === previousDigest &&
          pending.expires > now(),
      },
    );
  }
  const add =
    cmd.match(
      /^(?:(?:新建|增加|添加|新增|写入|加入|创建)(?:一条|一个|个)?(?:我的|个人)?待办(?:事项|任务)?|add (?:a )?task)[：:，,\s]*(.+)$/iu,
    ) ??
    cmd.match(
      /^(?:把|将)(.+?)(?:加入|添加到|放进|存为|保存到)(?:我的|个人)?待办(?:事项)?[。！!]?$/u,
    );
  const update = cmd.match(
    /^(?:还要|再加上|再加|补充|另外加上|再补充|追加|修改为|改成|also )(?=.+)[：:，,\s]*(.+)$/iu,
  );
  if (
    !add &&
    !update &&
    (key.length < 5 ||
      (/[?？]$/.test(cmd) &&
        !/^(?:如何|怎么|怎样)(?:解决|修复|处理)/.test(cmd)))
  ) {
    return done(answer ? "要回答一般问题，请选择「仅问模型」。" + help : help);
  }
  let objective = cmd;
  const saveNow = !!add && !/[?？]$/.test(cmd);
  if (saveNow) objective = add[1].trim();
  else if (update) {
    const previous = requirePrevious();
    objective = /^(?:修改为|改成)/.test(cmd)
      ? update[1].trim()
      : plain(previous.text) + "。" + update[1].trim();
  }
  if (objective.length < 5 && saveNow) objective = "待办事项：" + objective;
  check(
    objective.length >= 5 && objective.length <= 160,
    "请将这次需求和补充合并为 5 至 160 字。",
    422,
  );
  const plan = await use(
    "plan",
    { projectId, sourceIds, scenario: "auto", text: objective },
    saveNow,
  );
  if (saveNow) {
    const { task } = await use("saveTask", { digest: plan.digest }, true);
    return done("已添加到你的个人待办，未派单。", { task });
  }
  return done(
    plan.canDispatch
      ? "已准备好研发计划。请核对将分享的内容，再决定是否派单。"
      : "计划已整理好。你可以继续补充要求，也可以把它存为个人待办。",
    { plan },
  );
}
