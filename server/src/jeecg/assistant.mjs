import { randomUUID } from "node:crypto";
import {
  devSchemas,
  valid,
} from "../../../deploy/zhimai-iteration/dev-schema.mjs";
import { check, UserError } from "../services/collaboration/errors.mjs";
import { fingerprint, principal } from "./assistant-memory.mjs";
import { readDocuments } from "./assistant-docs.mjs";
import { createAssistantFlow, previewRdSkills } from "./assistant-flow.mjs";

import { converse } from "./assistant-conversation.mjs";
import { callAssistantTool } from "./assistant-mcp.mjs";
import { decompose } from "./assistant-planning.mjs";
import { defaultProfile, saveTask, editTask } from "./assistant-personal.mjs";

const uuid = (id) => valid(devSchemas.status.properties.projectId, id);
const personal = "00000000-0000-0000-0000-000000000000";
const draft = { id: personal, name: "个人空间", personal: true, documents: [] };
const stale = "记忆、资料或权限已变化，请重新生成方案。";
const safe = (s, minLength, maxLength) =>
  valid({ type: "string", minLength, maxLength }, s) &&
  s.isWellFormed() &&
  !/密码[是为]|验证码[是为]\d|\b(?:ghp_|github_pat_|xox[baprs]-|eyJ[\w-]{8,}\.)\S+|(?<![0-9])1[3-9]\d{9}(?![0-9])|\d{16,19}|https?:\/\/[^\s]+[?@]/iu.test(
    s.normalize("NFKC"),
  );

const shapes = {
  home: [],
  availability: [],
  listTasks: [],
  recall: ["text"],
  chat: [
    "text",
    "projectId",
    "sourceIds",
    "turnId",
    "previousDigest",
    "askModel",
  ],
  profile: ["name", "style"],
  saveTask: ["digest"],
  setTask: ["id", "revision", "status"],
  removeTask: ["id", "revision"],
  remember: ["text", "eventId"],
  forget: ["id"],
  plan: ["projectId", "sourceIds", "text"],
  dispatch: ["digest", "confirmed"],
};
function validate(input) {
  const fields = shapes[input?.action];
  const keys =
    input?.action === "plan" && Object.hasOwn(input, "scenario")
      ? [...fields, "scenario"]
      : fields;
  check(
    typeof input?.action === "string" &&
      Object.hasOwn(shapes, input.action) &&
      Object.keys(input).length === keys.length + 1 &&
      keys.every((k) => Object.hasOwn(input, k)),
    "请检查助理操作参数。",
    422,
  );
  if (input.action === "chat") {
    check(
      uuid(input.turnId) &&
        typeof input.askModel === "boolean" &&
        (input.previousDigest === null ||
          (typeof input.previousDigest === "string" &&
            /^[0-9a-f]{64}$/.test(input.previousDigest))) &&
        uuid(input.projectId) &&
        Array.isArray(input.sourceIds) &&
        input.sourceIds.length <= 8 &&
        input.sourceIds.every(uuid) &&
        new Set(input.sourceIds).size === input.sourceIds.length &&
        safe(input.text, 1, input.askModel ? 800 : 180),
      "请检查问题长度和所选资料，并移除敏感信息。",
      422,
    );
  }
  if (input.action === "recall")
    check(safe(input.text, 1, 180), "请检查查询内容。", 422);
  if (input.action === "profile")
    check(
      safe(input.name, 1, 20) && ["standard", "concise"].includes(input.style),
      "请填写 1 至 20 字的助理名称，并选择拆解风格。",
      422,
    );
  if (input.action === "setTask" || input.action === "removeTask")
    check(
      uuid(input.id) &&
        Number.isSafeInteger(input.revision) &&
        input.revision > 0 &&
        (input.action === "removeTask" ||
          ["todo", "done"].includes(input.status)),
      "请检查待办和版本。",
      422,
    );
  if (input.action === "remember")
    check(
      uuid(input.eventId) && safe(input.text, 1, 180),
      "请只填写简短的工作偏好，移除账号、联系方式和凭据。",
      422,
    );
  if (input.action === "forget") check(uuid(input.id), "请指定本人记忆。", 422);
  if (input.action === "plan")
    check(
      uuid(input.projectId) &&
        (input.scenario === undefined ||
          [
            "auto",
            "personal",
            "research",
            "operations",
            "development",
          ].includes(input.scenario)) &&
        safe(input.text, 5, 160) &&
        Array.isArray(input.sourceIds) &&
        input.sourceIds.length <= 8 &&
        input.sourceIds.every(uuid) &&
        new Set(input.sourceIds).size === input.sourceIds.length,
      "请填写 5 至 160 字的可分享需求，移除个人信息或凭据，最多选择 8 份文档。",
      422,
    );
  if (input.action === "dispatch" || input.action === "saveTask")
    check(
      (input.action === "saveTask" || input.confirmed === true) &&
        typeof input.digest === "string" &&
        /^[a-f0-9]{64}$/.test(input.digest),
      "请先核对分享内容并确认派单。",
      422,
    );
}

export function createAssistant({
  memberId,
  allowed = (id) => !!memberId && memberId === id,
  requireAccountKey = false,
  companyId,
  store,
  index,
  projects,
  flow = createAssistantFlow,
  answer = null,
  now = Date.now,
}) {
  const sessions = new Map();
  async function compile(ctx, owner, state, input) {
    const choices = await projects(ctx);
    const project = choices.find((p) => p.id === input.projectId);
    check(project, "项目不可用，请重新选择。");
    const base = project.knowledge ?? [];
    const visible = new Set(project.documents.map((d) => d.id));
    check(
      input.sourceIds.every((id) => visible.has(id)),
      "请选择当前项目授权的文档。",
    );
    const sourceIds = [...new Set([...base, ...input.sourceIds])];
    check(sourceIds.length <= 8, "项目知识库和文档合计最多 8 份。", 422);
    const scope = {
      companyId,
      projectId: project.id,
      call: ctx.call,
      userId: ctx.userId,
    };
    let docs = [];
    try {
      if (sourceIds.length)
        docs = await readDocuments({
          ...scope,
          sourceIds,
          query: input.text,
          grants: [...visible, ...base].map((sourceId) => ({
            companyId,
            projectId: project.id,
            sourceId,
          })),
        });
    } catch {
      throw new UserError(409, "无法核验所选文档的版本或权限，请重新选择。");
    }
    const hits = await index.search(owner, state.memories, input.text);
    const plan = decompose(input.text, [...hits, ...docs], {
      scenario: input.scenario ?? "auto",
      style: state.profile?.style ?? defaultProfile.style,
    });
    if (plan.scenario === "development") {
      plan.skillPreview = previewRdSkills(project.id, plan.objective);
    }
    const refs = [
      ...hits.map((m) => ({
        kind: "memory",
        title: "个人记忆",
        excerpt: m.text,
      })),
      ...docs.map((d) => ({
        kind: "document",
        title: d.title + " · 第 " + d.rev + " 版",
        excerpt: d.text,
      })),
    ];
    const canDispatch = !!(
      ctx.userId &&
      ctx.dispatch &&
      project.id !== personal &&
      plan.scenario === "development" &&
      (await flow(scope).ready())
    );
    const version = fingerprint([
      state.revision,
      project.id,
      project.name,
      sourceIds,
      hits.map((m) => m.id),
      docs.map((d) => [d.id, d.rev, d.contentHash]),
      plan,
    ]);
    return { scope, version, plan, refs, canDispatch };
  }

  return async function handle(ctx, input, accountKey, internal = null) {
    const probe = ["home", "availability"].includes(input?.action);
    if (!allowed(ctx.memberId) || !companyId || ctx.companyId !== companyId) {
      if (probe) return { enabled: false };
      throw new UserError(403, "当前账号暂时无法使用星鳐。");
    }
    validate(input);
    const owner = principal(ctx);
    check(ctx.sessionId);
    const sessionKey = fingerprint([owner, ctx.sessionId]);
    // accountKey detects stale tabs. Only the verified directory selects the row.
    if (accountKey !== undefined || (requireAccountKey && !probe))
      check(
        accountKey === sessionKey,
        "登录账号或会话已变化，请刷新后再试。",
        401,
      );
    if (input.action === "availability")
      return { enabled: true, accountKey: sessionKey };
    // The UI never chooses a tool, an actor or a destination. The in-process
    // MCP client is bound to this exact account and reruns business validation.
    if (input.action === "chat") {
      check(
        accountKey === sessionKey,
        "登录账号或会话已变化，请刷新后再试。",
        401,
      );
      return converse({
        input,
        answer,
        now,
        pending: sessions.get(sessionKey),
        execute: (body, privateSave) =>
          handle(ctx, body, accountKey, {
            privateTurn: privateSave ? input.turnId : null,
          }),
      });
    }
    if (
      !internal &&
      ["saveTask", "setTask", "dispatch"].includes(input.action)
    ) {
      const { action, ...args } = input;
      const { result } = await callAssistantTool(action, args, (body) =>
        handle(ctx, body, accountKey, {}),
      );
      return result;
    }
    const list = input.action === "home" ? await projects(ctx) : undefined;
    return store(owner, async (state, journal) => {
      const log = (kind, info = {}) => {
        state.events.unshift({
          eventId: randomUUID(),
          kind,
          createdAt: new Date(now()).toISOString(),
          ...info,
        });
        state.events.length = Math.min(state.events.length, 100);
      };
      switch (input.action) {
        case "listTasks":
          return {
            tasks: (state.tasks ?? []).map(
              ({ id, revision, title, status }) => ({
                id,
                revision,
                title,
                status,
              }),
            ),
          };
        case "recall": {
          const hits =
            input.text === "我的记忆"
              ? state.memories
              : await index.search(owner, state.memories, input.text);
          return { memories: hits.map(({ text }) => text) };
        }
        case "home": {
          return {
            enabled: true,
            accountKey: sessionKey,
            conversation: true,
            canAskModel: !!answer,
            memberName: ctx.memberName ?? "",
            profile: state.profile ?? defaultProfile,
            tasks: state.tasks ?? [],
            projects: list.map(({ id, name, documents }) => ({
              id,
              name,
              personal: id === personal,
              documents,
            })),
            canDispatch: Boolean(
              ctx.userId && ctx.dispatch && list.some((p) => p.id !== personal),
            ),
            memories: state.memories.map(({ id, text, createdAt }) => ({
              id,
              text,
              createdAt,
            })),
            events: state.events
              .slice(0, 12)
              .map(({ kind, createdAt, issueId }) => ({
                kind,
                createdAt,
                issueId,
              })),
          };
        }
        case "profile": {
          const { name, style } = input;
          const old = state.profile ?? defaultProfile;
          if (old.name !== name || old.style !== style) {
            state.profile = { name, style };
            state.revision++;
            log("profile");
          }
          return { profile: state.profile ?? defaultProfile };
        }
        case "setTask":
        case "removeTask":
          return editTask(state, input, log, new Date(now()).toISOString());
        case "remember": {
          const old = state.memories.find((m) => m.id === input.eventId);
          if (old) {
            check(old.text === input.text, "请为新内容重新保存。", 409);
            return { saved: true };
          }
          check(
            !state.events.some((e) => e.memoryId === input.eventId) &&
              !(await journal?.wasMemoryRetired(input.eventId)),
            "这条记忆已撤回。",
            409,
          );
          if (state.memories.some((m) => m.text === input.text))
            return { saved: true };
          check(
            state.memories.length < 50,
            "个人记忆已满，请先清理不再使用的内容。",
            409,
          );
          state.memories.unshift({
            id: input.eventId,
            text: input.text,
            createdAt: new Date(now()).toISOString(),
          });
          state.revision++;
          log("remember", { memoryId: input.eventId });
          return { saved: true };
        }
        case "forget": {
          const i = state.memories.findIndex((m) => m.id === input.id);
          check(i >= 0, "未找到这条个人记忆。", 404);
          state.memories.splice(i, 1);
          state.revision++;
          log("forget", { memoryId: input.id });
          return { removed: true };
        }
        case "plan": {
          const { plan, refs, version, canDispatch } = await compile(
            ctx,
            owner,
            state,
            input,
          );
          // A repeated private "add todo" message may arrive after a lost reply.
          // Bind retries to the actor and turn, separate from dispatch IDs.
          const hash = internal?.privateTurn
            ? fingerprint([owner, "private-task", internal.privateTurn])
            : null;
          const requestId = hash
              ? [
                  hash.slice(0, 8),
                  hash.slice(8, 12),
                  "4" + hash.slice(13, 16),
                  "a" + hash.slice(17, 20),
                  hash.slice(20, 32),
                ].join("-")
              : randomUUID(),
            digest = fingerprint([requestId, sessionKey, version]);
          check(
            sessions.has(sessionKey) || sessions.size < 1024,
            "待确认方案较多，请稍后重试。",
            503,
          );
          // Release unconfirmed text even on an idle service. Replacing a plan
          // cancels its own timer without touching another member's preview.
          clearTimeout(sessions.get(sessionKey)?.timer);
          const ttl = 600000;
          const timer = setTimeout(() => {
            if (sessions.get(sessionKey)?.digest === digest)
              sessions.delete(sessionKey);
          }, ttl).unref();
          sessions.set(sessionKey, {
            timer,
            digest,
            requestId,
            version,
            canDispatch: canDispatch && !internal?.privateTurn,
            input: structuredClone(input),
            expires: now() + ttl,
          });
          log("plan");
          return {
            ...plan,
            references: refs,
            canDispatch,
            canSave: true,
            digest,
          };
        }
        case "saveTask":
        case "dispatch": {
          const pending = sessions.get(sessionKey);
          check(
            pending?.digest === input.digest && pending.expires > now(),
            "请在本人当前会话重新预览并确认。",
            409,
          );
          const saving = input.action === "saveTask";
          if (saving) {
            const task = state.tasks?.find((t) => t.id === pending.requestId);
            if (task) {
              check(task.objective === pending.input.text, stale, 409);
              return { task };
            }
            check(
              !state.events.some(
                (e) =>
                  e.kind === "removeTask" && e.taskId === pending.requestId,
              ),
              stale,
              409,
            );
          } else {
            check(
              pending.canDispatch && ctx.dispatch && ctx.userId,
              stale,
              409,
            );
          }
          const delivered =
            !saving &&
            state.events.find(
              (e) => e.kind === "dispatch" && e.digest === input.digest,
            );
          if (delivered) return delivered.receipt;
          const { plan, scope, version, canDispatch } = await compile(
            ctx,
            owner,
            state,
            pending.input,
          );
          check(
            (saving || canDispatch) &&
              pending.version === version &&
              pending.expires > now() &&
              pending === sessions.get(sessionKey),
            stale,
            409,
          );
          if (saving)
            return saveTask(
              state,
              pending.requestId,
              plan,
              log,
              new Date(now()).toISOString(),
            );
          const { title, objective, acceptance } = plan;
          const receipt = await flow(scope).start({
            requestId: pending.requestId,
            title,
            objective,
            acceptance,
          });
          log("dispatch", {
            digest: input.digest,
            issueId: receipt.issueId,
            receipt,
          });
          return receipt;
        }
      }
    });
  };
}
export { draft, decompose };
