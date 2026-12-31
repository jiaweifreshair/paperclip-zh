import { check } from "../services/collaboration/errors.mjs";

// A saved task contains only the user's request and the reviewed template.
// Never copy reference excerpts, document metadata or any session identifiers.
export const defaultProfile = { name: "我的 AI 总助", style: "standard" };

export function saveTask(state, id, plan, log, timestamp) {
  const tasks = (state.tasks ??= []);
  check(tasks.length < 40, "个人待办已满，请先移除不再需要的任务。", 409);
  const { title, objective, scenario, steps, acceptance } = plan;
  const task = {
    id,
    title,
    objective,
    scenario,
    steps,
    acceptance,
    status: "todo",
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  tasks.unshift(task);
  log("saveTask", { taskId: task.id, revision: task.revision, status: task.status });
  return { task };
}

export function editTask(state, input, log, timestamp) {
  const tasks = state.tasks ?? [];
  const i = tasks.findIndex((t) => t.id === input.id);
  check(i !== -1, "未找到这条个人待办。", 404);
  const task = tasks[i];
  check(task.revision === input.revision, "待办已更新，请刷新后重试。", 409);
  if (input.action === "removeTask") {
    tasks.splice(i, 1);
    // Invalidate old previews on every device, including a late retry of save.
    state.revision++;
    log("removeTask", { taskId: task.id, revision: task.revision });
    return { removed: true };
  }
  if (input.status !== task.status) {
    task.status = input.status;
    task.revision++;
    task.updatedAt = timestamp;
    log("setTask", { taskId: task.id, revision: task.revision, status: task.status });
  }
  return { task };
}
