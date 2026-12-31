import { createHash, randomBytes, randomUUID } from "node:crypto";
import { UserError, check } from "../services/collaboration/errors.mjs";
import { createPasswordLogin, PasswordLoginError } from "./jeecg-password.mjs";
import { registerDeviceLogin } from "./device-login.mjs";

export function registerOrganizationLogin(
  app,
  { issuer, tenant, local, directoryOrigin, appOrigin, company, bind, deviceProjection, request = fetch },
) {
  const sessions = new Map();
  const direct = createPasswordLogin(issuer, tenant, request);
  const cookieFor = req => req.nuphosWeb
    ? (local ? "zm_tasks_test" : "__Host-zm_tasks")
    : (local ? "zm_org_test" : "__Host-zm_org");
  function forget(key) {
    const session = sessions.get(key);
    sessions.delete(key);
    if (session?.owned) void direct.revoke(session.token);
  }
  const digest = (s) => createHash("sha256").update(s).digest("hex");
  const clear = () => {
    for (const [id, s] of sessions)
      if (s.until < Date.now()) forget(id);
  };
  setInterval(clear, 60_000).unref();
  const options = {
    sameSite: "strict",
    secure: !local,
    httpOnly: true,
    path: "/",
  };
  async function jeecg(path, token, data) {
    const headers = {
      "Content-Type": "application/json",
      "X-Tenant-Id": String(tenant),
    };
    if (token) headers["X-Access-Token"] = token;
    const response = await request(issuer + path, {
      method: data ? "POST" : "GET",
      headers,
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    if (response.status >= 500)
      throw new UserError(503, "暂时无法连接组织服务");
    const j = await response.json().catch(() => null);
    if (j?.success !== true || !response.ok)
      throw new UserError(401, "登录已过期或当前组织成员已停用。");
    return j.result;
  }
  async function directory(token) {
    const d = await jeecg("/zhimai/directory", token);
    check(
      d?.tenant === tenant && d.me?.id && typeof d.admin === "boolean",
      "未找到当前组织身份",
      401,
    );
    return d;
  }
  // Check the source role on every request, independently of the reduced
  // task permissions. A role change requires a fresh device approval.
  async function taskDirectory(token) {
    const source = await directory(token);
    const member = deviceProjection ? deviceProjection(source) : source;
    check(!member.admin && member.me.id === source.me.id && member.tenant === source.tenant,
      "当前身份不可连接客户端", 403);
    return { ...member, sourceAdmin: source.admin };
  }
  function sessionId(req) {
    const cookieName = cookieFor(req);
    const entries = (req.headers.cookie || "")
      .split(/;\s*/)
      .filter((v) => v.startsWith(cookieName + "="));
    return entries.length === 1
      ? digest(entries[0].slice(cookieName.length + 1))
      : "";
  }
  function openSession(req, res, token, d, scope, owned = false) {
    forget(sessionId(req));
    const handle = randomBytes(32).toString("hex");
    sessions.set(digest(handle), {
      token, owned, webTask: !!req.nuphosWeb,
      id: d.me.id,
      scope,
      board: d.admin ? scope : null,
      sourceAdmin: d.sourceAdmin ?? d.admin,
      sessionId: randomUUID(),
      until: Date.now() + 8 * 3600000,
    });
    res.cookie(cookieFor(req), handle, { ...options, maxAge: 8 * 3600000 });
    return res.json({ ok: true, prefix: scope.prefix });
  }
  // Browser task sessions use a separate cookie and never carry a board seat.
  // Desktop requests come from the main process in a private cookie partition.
  if (appOrigin) {
    for (const [path, kind] of [
      ["/organization/", "board"],
      ["/organization/tasks/", "tasks"],
      ["/organization/device/", "desktop"],
    ]) {
      for (const operation of ["captcha", "login"]) {
        app.post(path + operation, async (req, res, next) => {
          let token;
          try {
            const origin = req.get("Origin");
            check(req.is("application/json") && (kind === "desktop" ? !origin : origin === appOrigin));
            check(!req.url?.includes("?") && !req.headers.authorization && !req.headers["x-access-token"]);
            if (kind !== "board") check(deviceProjection, "当前组织未启用任务服务", 403);
            if (operation === "captcha") {
              check(req.body && Object.keys(req.body).length === 0, "请重新获取验证码。", 400);
              return res.json(await direct.captcha());
            }
            token = await direct.login(req.body);
            const board = kind === "board";
            const d = board ? await directory(token) : await taskDirectory(token);
            if (board) check(d.admin, "此账号没有协同管理权限", 403);
            const scope = await (board ? bind(d) : company(d));
            req.nuphosWeb = kind === "tasks";
            return openSession(req, res, token, d, scope, true);
          } catch (error) {
            if (token) await direct.revoke(token);
            if (error instanceof PasswordLoginError) return next(new UserError(error.status, error.message));
            return next(error instanceof UserError ? error : new UserError(503, "登录服务暂时不可用。"));
          }
        });
      }
    }
  }
  registerDeviceLogin(app, {
    tenant,
    directoryOrigin,
    directory: taskDirectory,
    company,
    finish: openSession,
    async verify(req, res) {
      const { session } = await currentSession(req);
      check(!session.board, "请使用员工账号连接客户端。");
      return res.status(204).end();
    },
    disconnect(req, res) {
      const key = sessionId(req);
      const session = sessions.get(key);
      check(!session?.board, "请使用员工账号连接客户端。");
      forget(key);
      res.clearCookie(cookieFor(req), options);
      return res.status(204).end();
    },
  });
  app.all("/organization/session", async (req, res, next) => {
    try {
      check(req.get("Origin") === directoryOrigin);
      res.set({
        "Access-Control-Allow-Origin": directoryOrigin,
        Vary: "Origin",
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type, X-Access-Token",
      });
      if (req.method === "OPTIONS") return res.status(204).end();
      const token = req.get("X-Access-Token");
      check(
        req.method === "POST" &&
          req.is("application/json") &&
          req.body?.tenant === tenant &&
          token,
        "请先选择对应组织",
      );
      forget(sessionId(req));
      const d = await directory(token);
      check(d.admin, "请在组织门户点击「连接 Velaris」，然后返回客户端办理任务。");
      const scope = await bind(d);
      return openSession(req, res, token, d, scope);
    } catch (e) {
      next(e);
    }
  });
  async function logout(req, res) {
    const key = sessionId(req);
    const session = sessions.get(key);
    sessions.delete(key);
    res.clearCookie(cookieFor(req), options);
    if (session?.owned) await direct.revoke(session.token);
    else if (session?.board) await jeecg("/sys/logout", session.token, {});
    return res.json({ ok: true });
  }
  // API, web navigation and WebSocket handshakes enforce the same live scope.
  // Once revoked, a session must never resume merely because a role was restored.
  async function currentSession(req, optional = false) {
    const key = sessionId(req);
    const session = sessions.get(key);
    try {
      check(session && session.webTask === !!req.nuphosWeb && session.until > Date.now(), "请使用组织账号登录", 401);
      const d = await (session.board ? directory : taskDirectory)(session.token);
      check(
        session.id === d.me.id && Boolean(session.board) === d.admin &&
          session.sourceAdmin === (d.sourceAdmin ?? d.admin),
        "组织身份已变更，请重新登录",
        401,
      );
      const scope = await company(d);
      check(
        scope.company === session.scope.company &&
          scope.prefix === session.scope.prefix,
        "工作区已变更，请重新进入",
        401,
      );
      check(
        sessions.get(key) === session && session.until > Date.now(),
        "会话已失效",
        401,
      );
      const { sourceAdmin: _sourceAdmin, ...visible } = d;
      return { session, directory: visible };
    } catch (e) {
      if (e instanceof UserError && [401, 403].includes(e.status)) {
        forget(key);
        if (optional) return null;
      }
      throw e;
    }
  }
  return { currentSession, logout };
}
