import { randomBytes } from "node:crypto";
import { check } from "../services/collaboration/errors.mjs";

// One short-lived grant per desktop. The human code alone cannot claim it.
// Each installation is scoped to a single issuer and tenant. No durable credentials.
const ttl = 180_000;
export function registerDeviceLogin(app, config, now = Date.now) {
  const pending = new Map();
  const removeExpired = () => {
    for (const [key, row] of pending)
      if (row.until <= now()) pending.delete(key);
  };
  const timer = setInterval(removeExpired, 30_000);
  timer.unref();
  const path = "/organization/device/";
  const invalid = "连接码无效或已过期，请在客户端重新获取。";

  app.all(path + "approve", async (req, res, next) => {
    try {
      check(req.get("Origin") === config.directoryOrigin);
      res.set({
        "Access-Control-Allow-Origin": config.directoryOrigin,
        Vary: "Origin",
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type, X-Access-Token",
      });
      if (req.method === "OPTIONS") return res.status(204).end();
      const token = req.get("X-Access-Token");
      check(req.method === "POST" && req.is("application/json") && token);
      check(req.body?.tenant === config.tenant, "请核对当前组织。");
      const d = await config.directory(token);
      check(
        !d.admin && d.tenant === config.tenant,
        "请使用员工账号连接客户端。",
      );
      const scope = await config.company(d);
      const code = String(req.body.code).replace(/[\s-]/g, "").toUpperCase();
      removeExpired();
      const row = [...pending.values()].find((p) => p.code === code);
      check(row && !row.grant, invalid, 410);
      row.grant = { token, id: d.me.id, company: scope.company, sourceAdmin: d.sourceAdmin };
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  // Native requests use POST bodies, never a URL or the browser's cookie jar.
  app.post(path + ":operation", async (req, res, next) => {
    try {
      check(req.is("application/json") && !req.get("Origin"));
      removeExpired();
      const op = req.params.operation;
      // These operate only on the desktop's isolated session cookie. Disconnect
      // leaves the employee's browser and other Jeecg applications signed in.
      if (op === "verify") return await config.verify(req, res);
      if (op === "disconnect") return config.disconnect(req, res);
      if (op === "start") {
        check(pending.size < 128, "连接请求较多，请稍后重试。", 429);
        const key = randomBytes(32).toString("hex");
        const code = randomBytes(5).toString("hex").toUpperCase();
        check(
          ![...pending.values()].some((row) => row.code === code),
          "请重试。",
          409,
        );
        pending.set(key, { code, until: now() + ttl });
        return res.json({ key, code, expiresIn: ttl / 1000 });
      }
      const key = req.body?.key;
      if (op === "cancel") {
        pending.delete(key);
        return res.status(204).end();
      }
      check(op === "claim", "入口不存在", 404);
      const row = pending.get(key);
      check(row, invalid, 410);
      if (!row.grant) return res.status(202).json({ pending: true });
      // Consume before awaiting I/O. Recheck the actual user and company at redemption.
      pending.delete(key);
      const { token, id, company } = row.grant;
      const d = await config.directory(token);
      check(d.me.id === id && !d.admin && d.tenant === config.tenant &&
        row.grant.sourceAdmin === d.sourceAdmin);
      const scope = await config.company(d);
      check(company === scope.company && row.until > now(), invalid, 410);
      return config.finish(req, res, token, d, scope);
    } catch (error) {
      next(error);
    }
  });
}
