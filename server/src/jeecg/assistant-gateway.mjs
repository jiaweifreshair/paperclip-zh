import { createAssistantAnswer } from "./assistant-answer.mjs";
import { assistantAccess } from "./assistant-access.mjs";
import { request } from "node:http";
import { createAssistant, draft } from "./assistant.mjs";
import { personalStore, createMemoryIndex } from "./assistant-memory.mjs";
import { check, UserError } from "../services/collaboration/errors.mjs";

const uuid = (id) =>
  typeof id === "string" &&
  /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const plugin = "plugins/zhimai.plugin-org/";
const operations = [
  "actions/source-read",
  "actions/flow-start",
  "data/flows",
  "data/flow-detail",
  "data/governance",
];

// Loop back through the *same* authenticated gateway on its fixed listen
// port. This preserves session revocation, project filtering, plugin checks
// and the prohibition on bypassing managed collaboration routes.
export function localCall({ port, origin, cookie, companyId }) {
  const handles = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((p) => /^(__Host-zm_org|zm_org_test)=[a-zA-Z0-9_-]+$/.test(p));
  check(handles.length === 1);
  return (path, body) => {
    const allowed = body
      ? operations.some((op) => path === plugin + op) &&
        body.companyId === companyId
      : path === "companies/" + companyId + "/projects" ||
        (path.startsWith("projects/") && uuid(path.slice(9)));
    check(allowed);
    const message = body ? JSON.stringify(body) : undefined;
    const headers = {
      Host: origin.host,
      Origin: origin.origin,
      Cookie: handles[0],
      Accept: "application/json",
    };
    if (body)
      Object.assign(headers, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(message),
      });
    return new Promise((resolve, reject) => {
      const fail = () => reject(new UserError(502, "当前无法核验项目或文档。"));
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/" + path,
          method: body ? "POST" : "GET",
          headers,
          agent: false,
          signal: AbortSignal.timeout(15000),
        },
        (res) => {
          if (res.statusCode !== 200 && res.statusCode !== 201) {
            res.resume();
            return fail();
          }
          const data = [];
          let size = 0;
          res
            .on("error", fail)
            .on("data", (chunk) => {
              if ((size += chunk.length) > 4 * 1024 * 1024) {
                res.destroy();
                fail();
              } else data.push(chunk);
            })
            .on("end", () => {
              try {
                resolve(JSON.parse(Buffer.concat(data)));
              } catch {
                fail();
              }
            });
        },
      );
      req.on("error", fail);
      req.end(message);
    });
  };
}

export async function catalog({
  companyId,
  call,
  userId,
  knowledge = {},
  pilot = false,
}) {
  if (!userId) return [draft];
  let rows;
  try {
    rows = await call("companies/" + companyId + "/projects");
  } catch {
    return [draft];
  }
  if (!Array.isArray(rows)) return [draft];
  const visible = rows.filter(
    (p) =>
      uuid(p.id) &&
      p.companyId === companyId &&
      typeof p.name === "string" &&
      p.id !== draft.id &&
      (!pilot || p.name.includes("智脉")) &&
      p.archivedAt === null &&
      !p.pausedAt &&
      ["planned", "in_progress", "backlog"].includes(p.status),
  );
  let sources = [];
  try {
    const { data } = await call(plugin + "data/governance", {
      companyId,
      params: {},
    });
    if (
      data.admins.some(
        (a) =>
          a.userId === userId &&
          a.companyId === companyId &&
          a.status === "active",
      )
    ) {
      sources = data.feishuSources
        .filter(
          (s) =>
            uuid(s.id) &&
            (s.companyId === undefined || s.companyId === companyId) &&
            s.reviewRequired === false &&
            s.leaseUntilMs > Date.now() &&
            typeof s.title === "string",
        )
        .map(({ id, title }) => ({ id, title }));
    }
  } catch {
    /* no document metadata without a verified plugin role */
  }
  // Titles are choices only. Auto-inclusion requires an explicit server-side
  // mapping. Never infer access or make an automatic match by document name.
  const projects = visible.map(({ id, name }) => ({
    id,
    name,
    documents: sources,
    knowledge: knowledge[id] ?? [],
  }));
  if (pilot && !projects.length) return [{ ...draft, documents: sources }];
  return [draft, ...projects];
}

export function setupAssistant({ env, sql, issuer, tenant, origin, port }) {
  const policy = assistantAccess(env);
  if (policy.mode === "off") {
    return {
      handle: async ({ input }) => {
        check(
          ["home", "availability"].includes(input.action),
          "助理尚未启用。",
        );
        return { enabled: false };
      },
      close() {},
    };
  }
  const companyId = env.ZM_COMPANY_ID;
  check(uuid(companyId));
  const knowledge = JSON.parse(env.ZM_ASSISTANT_KNOWLEDGE || "{}");
  check(
    typeof knowledge === "object" &&
      knowledge &&
      !Array.isArray(knowledge) &&
      Object.entries(knowledge).every(
        ([key, ids]) =>
          uuid(key) && Array.isArray(ids) && ids.length <= 8 && ids.every(uuid),
      ),
  );
  const index = createMemoryIndex(env.ZM_ASSISTANT_PYTHON, {embeddingDir: env.ZM_ASSISTANT_EMBEDDING_DIR || undefined});
  const invoke = createAssistant({
    answer: createAssistantAnswer(env),
    allowed: policy.allowed,
    requireAccountKey: policy.mode !== "pilot",
    companyId,
    index,
    store: personalStore(sql),
    projects: catalog,
  });
  // Each privileged plan may call the authenticated gateway inside a
  // transaction. Reserve pool capacity for its directory and access checks.
  let compiling = 0;
  return {
    close: index.close,
    async handle({ req, session, directory, input }) {
      const { view, companyId: requested, accountKey, ...body } = input;
      const memberId = directory.me.id;
      check(
        !req.get("authorization") &&
          (requested === undefined || requested === session.scope.company),
      );
      check(
        session.id === memberId && directory.tenant === tenant,
        "登录身份已变化，请刷新后重试。",
        401,
      );
      const board =
        directory.admin === true &&
        session.board &&
        session.board.company === companyId &&
        session.board.id === "jeecg:" + companyId + ":" + memberId &&
        session.scope.company === companyId &&
        policy.allowed(memberId)
          ? session.board
          : null;
      let loopback;
      const ctx = {
        issuer,
        tenant,
        memberId,
        memberName: directory.me.name,
        companyId: session.scope.company,
        sessionId: session.sessionId,
        userId: board?.id ?? null,
        dispatch: !!board && policy.dispatch(memberId),
        pilot: policy.mode === "pilot",
        knowledge,
        call: board
          ? (path, payload) =>
              (loopback ??= localCall({
                port,
                origin,
                cookie: req.headers.cookie ?? "",
                companyId,
              }))(path, payload)
          : undefined,
      };
      const nested =
        board && ["plan", "saveTask", "dispatch", "chat"].includes(body.action);
      if (nested) {
        check(compiling < 4, "当前请求较多，请稍后再试。", 503);
        compiling++;
      }
      try {
        return await invoke(ctx, body, accountKey);
      } finally {
        if (nested) compiling--;
      }
    },
  };
}
