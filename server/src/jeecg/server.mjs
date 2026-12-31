// Jeecg-managed deployment entry point. Never mounts Better Auth, board bypass or local registration.
import { accounting, checkExecution, executionOverview } from "./execution.mjs";
import { isAgentBudgetWrite } from "./agent-budget-access.mjs";
import { organizationChatAccess } from "./model-chat-access.mjs";
import { nativeBoard, bindBoard, organizationScope } from "./paperclip.mjs";
import { registerOrganizationLogin } from "./organization-login.mjs";
import { boardAssets } from "./board-assets.mjs";
import { setupLiveEventsWebSocketServer } from "../realtime/live-events-ws.ts";
import { existsSync, readFileSync } from "node:fs";
import express from "express";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  collaborate,
  UserError,
  check,
  ns,
} from "../services/collaboration/routing.mjs";

const env = process.env;
const issuer = new URL(env.JEECG_URL).href.replace(/\/$/, "");
const origin = new URL(env.ZM_ORIGIN);
const tenant = Number(env.ZM_TENANT);
const local = env.ZM_LOCAL_TEST === "1";
const secure = (u) =>
  u.protocol === "https:" ||
  (u.protocol === "http:" && u.hostname === "127.0.0.1");
if (
  !secure(origin) ||
  !secure(new URL(issuer)) ||
  origin.pathname !== "/" ||
  !Number.isSafeInteger(tenant) ||
  tenant <= 0 ||
  !env.DATABASE_URL ||
  (!local && origin.protocol !== "https:") ||
  (local && origin.hostname !== "127.0.0.1")
)
  throw Error("请配置有效的组织、数据库及 HTTPS 入口");
const sql = createRequire(
  new URL("../../../packages/db/package.json", import.meta.url),
)("postgres")(env.DATABASE_URL, { max: 8 });
const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  next();
});
// The native document form accepts up to 50,000 Unicode characters.
app.use(
  "/api/plugins/zhimai.plugin-org/actions/source-save",
  express.json({ limit: "256kb" }),
);
app.use(express.json({ limit: "48kb" }));
const orgURL = new URL(env.ZM_ORG_URL);
check(
  secure(orgURL) && orgURL.protocol === origin.protocol &&
    orgURL.origin !== origin.origin && !orgURL.username && !orgURL.password &&
    !orgURL.search && !orgURL.hash && !origin.username && !origin.password &&
    !origin.search && !origin.hash && !new URL(issuer).username &&
    !new URL(issuer).password && !new URL(issuer).search && !new URL(issuer).hash,
  "需要有效且独立的组织管理端地址",
);
app.get("/organization/sign-in.js", (_req, res) =>
  res.sendFile(fileURLToPath(new URL("./sign-in.mjs", import.meta.url))));
const port = Number(env.ZM_PORT || origin.port || 46375);
const registeredChat = env.ZM_CHAT_AGENT
  ? await (await import("./model-chat.mjs")).enableModelChat(sql, env)
  : null;
const chatAccess = organizationChatAccess(sql, ns, registeredChat);
const native = await nativeBoard(port, origin);
const assistant = (await import("./assistant-gateway.mjs")).setupAssistant({
  env, sql, issuer, tenant, origin, port,
});
const boardRoot =
  env.ZM_BOARD_ROOT ||
  fileURLToPath(new URL("../../../ui/dist-organization/", import.meta.url));
// Keep the signed-out pages' data-only image policy, including the tab icon.
const signInMark = readFileSync(boardRoot + "/favicon-32x32.png", "base64");
const entry = readFileSync(new URL("./board-entry.html", import.meta.url), "utf8")
  .replaceAll("/favicon-32x32.png", "data:image/png;base64," + signInMark);
const taskEntry = entry.replaceAll("Paperclip", "Nuphos").replaceAll("智脉协同", "我的任务")
  .replace("登录后进入工作总览", "登录后查看并处理分配给你的任务")
  .replace('data-app="board"', 'data-app="tasks"');
const hashes = Array.from(
  readFileSync(boardRoot + "/index.html", "utf8").matchAll(
    /<script(?:\s[^>]*)?>([^]*?)<\/script>/gi,
  ),
  (m) => "'sha256-" + createHash("sha256").update(m[1]).digest("base64") + "'",
).join(" ");
// The company deployment includes the Nuphos backend module. Without it
// retain the original employee-only pairing policy.
const nuphos = new URL("./nuphos-service.mjs", import.meta.url);
const { currentSession, logout } = registerOrganizationLogin(app, {
  deviceProjection: existsSync(nuphos) ? (await import(nuphos.href)).projectTaskMember : undefined,
  issuer,
  tenant,
  local,
  directoryOrigin: orgURL.origin,
  appOrigin: origin.origin,
  company: (d) => organizationScope(sql, d, issuer),
  bind: (d) => bindBoard(sql, d, issuer),
});
app.post(["/api/:op", "/nuphos-api/:op"], async (req, res, next) => {
  req.nuphosWeb = req.path.toLowerCase().startsWith("/nuphos-api/");
  try {
    check(
      req.get("Origin") === origin.origin && req.is("application/json"),
      "请求来源无效",
    );
    const op = req.params.op,
      b = req.body || {};
    if (
      ![
        "assistant",
        "organization-profile",
        "organization-model-chat",
        "logout",
        "state",
        "configure",
        "merchant",
        "link-merchant",
        "create",
        "run",
        "return",
        "review",
        "accept",
        "comment",
        "handover",
      ].includes(op)
    )
      return req.nuphosWeb ? res.status(404).end() : next();
    if (op === "logout") return await logout(req, res);
    const { session, directory: d } = await currentSession(req);
    const { company, prefix } = session.scope;
    if (op === "organization-model-chat")
      return res.json(await chatAccess.status(req, { session, directory: d }));
    if (op === "organization-profile") {
      return res.json({
        admin: d.admin,
        person: d.me.id,
        tenant,
        companyId: company,
        prefix,
      });
    }
    if (b.view === "admin" || ["configure", "handover", "merchant", "link-merchant"].includes(op))
      check(d.admin && session.board, "仅协同管理员可操作");
    if (b.companyId !== undefined)
      check(company === b.companyId, "工作区已切换，请刷新后重试");
    if (op === "assistant")
      return res.json(await assistant.handle({ req, session, directory: d, input: b }));
    const result = await collaborate(sql, d, issuer, op, {
      ...b,
      companyId: company,
    },accounting(native.locals.paperclipDb,company));
    if (op === "state") {
      result.runner = env.ZM_RUNNER;
      // Mark the isolated local test database without enabling the legacy
      // rehearsal relay or changing the normal workflow and authorizations.
      if (local) result.practice = true;
    }
    res.json(result);
  } catch (e) {
    next(e);
  }
});
// Do not expose the legacy local login or registration endpoints.
app.all(["/client", "/api/login", "/api/captcha"], (_req, res) =>
  res.status(404).json({ error: "请从组织管理进入业务流程" }),
);
app.get("/organization", (req, res) => res.redirect(orgURL.href));
app.use(
  "/assets/ip",
  express.static(
    fileURLToPath(
      new URL("../../../ui/src/components/zhimai-crew/ip/", import.meta.url),
    ),
  ),
);
app.use((req, res, next) => {
  res.set(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' ${hashes}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
  );
  next();
});
app.use(boardAssets(boardRoot));
app.use(async (req, res, next) => {
  try {
    req.nuphosWeb = req.path === "/nuphos.html";
    const api = req.path.startsWith("/api/") || req.path.startsWith("/nuphos-api/");
    if (api && /^\/api\/auth\/(?!get-session$|profile$)/.test(req.path))
      return res.status(404).end();
    const auth = await currentSession(req, !api);
    if (!auth && !api && ["GET", "HEAD"].includes(req.method)) {
      res.set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
      return res.type("html").send(req.nuphosWeb ? taskEntry : entry);
    }
    if (!auth) return res.status(401).end();
    const { session, directory: d } = auth;
    const board = session.board;
    if (!api) {
      if (req.nuphosWeb) {
        check(!board && !d.admin);
        return res.sendFile("index.html", { root: boardRoot });
      }
      if (board && ["/", "/admin", "/dashboard"].includes(req.path))
        return res.redirect("/" + encodeURIComponent(session.scope.prefix) + "/dashboard");
      const flows =
        "/" + encodeURIComponent(session.scope.prefix) + "/business-flows";
      if (
        req.path === "/business-flows" ||
        (!board && (req.path !== flows || req.query.tab !== "collaboration"))
      )
        return res.redirect(flows + "?tab=collaboration");
      if (
        /\/(auth|join|invite|profile|members|access|onboarding|settings|invites|board-claim)(\/|$)/i.test(
          req.path,
        )
      )
        return res.redirect(orgURL.href);
      return res.sendFile("index.html", { root: boardRoot });
    }
    check(board && d.admin, "当前身份仅可办理分配给自己的任务");
    check(!req.get("authorization"));
    const companyPath=/^\/api\/companies\/([0-9a-f-]{36})(?:\/|$)/i.exec(req.path);
    if(companyPath)check(companyPath[1]===board.company);
    const execution=/^\/api\/companies\/([0-9a-f-]{36})\/collaboration\/agents\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.exec(req.path);
    if(req.method==="GET" && execution) {
      return res.json(await executionOverview(sql,board.company,execution[2]));
    }
    if (
      req.method === "GET" &&
      req.path === "/api/companies/" + board.company + "/collaboration/flows"
    ) {
      // Only status and ids. Never send participants, notes or raw execution reports here.
      const rules = await sql.unsafe(
        `SELECT scene FROM ${ns}.collaboration_rules WHERE company_id=$1`,
        [board.company],
      );
      const phases = await sql.unsafe(
        `SELECT case_id,phase FROM ${ns}.collaboration_routes WHERE company_id=$1 AND case_id=ANY($2::uuid[])`,
        [
          board.company,
          String(req.query.ids || "")
            .split(",")
            .filter(Boolean)
            .slice(0, 100),
        ],
      );
      return res.json({
        scenes: rules.map((x) => x.scene),
        phases: Object.fromEntries(phases.map((r) => [r.case_id, r.phase])),
      });
    }
    check(
      !/\/(invites?|join-requests|members|memberships|access|instance-users|user-roles|board-claim|setup|bootstrap-admin)(\/|$)/i.test(
        req.path,
      ),
      "请通过组织管理维护人员",
    );
    if (req.method !== "GET" && req.method !== "HEAD") {
      check(req.get("Origin") === origin.origin);
      if (/^\/api\/(?:companies\/[0-9a-f-]+\/)?(?:agents|agent-hires)(?:\/|$)/.test(req.path)) {
        checkExecution(req.body);
      }
      const orgCall =
        /^\/api\/plugins\/zhimai\.plugin-org\/(data|actions)\/([a-z-]+)$/.exec(
          req.path,
        );
      if (orgCall) {
        const [_, channel, action] = orgCall;
        const { companyId, params } = req.body;
        check(
          req.method === "POST" &&
            companyId === board.company &&
            (!params?.companyId || params.companyId === companyId),
        );
        if (channel === "actions") {
          // The employee routing checks in collaborate are the sole authority for managed cases.
          check(
            /^(source-read|source-save|feishu-connect|feishu-sync-due|identity-manage|flow-(start|supply|confirm|toggle|stop|draft|deliver|reorchestrate))$/.test(
              action,
            ),
            "请通过人机协同配置人员",
          );
          if (action.startsWith("flow-") && action !== "flow-toggle") {
            const [assigned] = await sql.unsafe(
              `SELECT 1 FROM ${ns}.collaboration_rules
             WHERE company_id=$1 AND scene=$2 UNION ALL
             SELECT 1 FROM ${ns}.collaboration_routes WHERE company_id=$1 AND case_id::text=$3 LIMIT 1`,
              [
                companyId,
                params?.scene?.trim() || "",
                String(params?.caseId || "")
                  .trim()
                  .toLowerCase(),
              ],
            );
            check(!assigned, "请在人机协同中处理此任务");
          }
        }
      } else
        check(
          /^\/api\/(?:companies\/[0-9a-f-]+\/)?(?:agents|agent-hires|issues|projects|goals|routines|inbox|user-preferences|workspace-preferences\/me|preferences)(\/|$)/.test(
            req.path,
          ) || (await isAgentBudgetWrite(sql, board.company, req)) ||
          (await chatAccess.isEnsure(req, auth)),
          "此操作不在组织版授权范围内",
        );
    }
    req.boundOrganizationSession = {
      session: { id: session.sessionId, userId: board.id },
      user: { id: board.id, name: d.me.name },
    };
    return native(req, res, next);
  } catch (e) {
    next(e);
  }
});
app.use((req, res) => res.status(404).json({ error: "入口不存在" }));
app.use((e, req, res, _next) => {
  if (e instanceof UserError)
    return res.status(e.status).json({ error: e.message });
  if (e.status === 404) return res.status(404).end();
  if (e.type === "entity.parse.failed" || e.type === "entity.too.large")
    return res.status(400).json({ error: "请求格式或大小不正确" });
  if (local)
    console.warn(
      String(e.message).slice(0, 135),
      e.stack?.split("\n").slice(1, 3),
    );
  else console.warn("managed operation failed", req.path, e.code || e.name);
  const safe =
    /^(请|神经节|同一组织|本机销量|当前本机|不同岗位|尚未配置|当前岗位|成员必须|岗位输出|推理服务|模型达到输出上限|模型未正常结束)/.test(
      e.message,
    );
  res.status(safe ? 422 : 503).json({
    error: safe
      ? e.message
      : "操作未完成，请检查组织服务和岗位状态后重新加载。",
  });
});

const server = app.listen(port, "127.0.0.1", () =>
  console.log("智脉组织版已启动", port),
);
setupLiveEventsWebSocketServer(server, native.locals.paperclipDb, {
  deploymentMode: "authenticated",
  async resolveSessionFromHeaders(headers) {
    if (headers.get("origin") !== origin.origin) return null;
    const auth = await currentSession({ headers: { cookie: headers.get("cookie") } }, true);
    if (!auth?.session.board) return null;
    const { session: s, directory: d } = auth;
    return {
      session: { id: s.sessionId, userId: s.board.id },
      user: { id: s.board.id, name: d.me.name },
    };
  },
});
for (const sig of ["SIGTERM", "SIGINT"])
  process.once(sig, () => {
    server.close(async () => {
      assistant.close();
      await sql.end();
      process.exit(0);
    });
  });
