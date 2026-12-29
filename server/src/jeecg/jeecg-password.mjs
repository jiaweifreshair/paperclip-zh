// Shared by the three application backends. Only the native service validates
// passwords and captchas. Neither the credentials nor its result reach logs.
import { randomBytes } from "node:crypto";

export class PasswordLoginError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const unavailable = () =>
  new PasswordLoginError(503, "登录服务暂时不可用，请稍后重试。");
const busy = () => new PasswordLoginError(429, "请求过于频繁，请稍后再试。");
const keyPattern = /^[0-9a-f]{32}$/;
const fields = ["username", "password", "captcha", "checkKey"];
export function createPasswordLogin(issuer, tenant, request = fetch) {
  const site = new URL(issuer);
  if (
    (site.protocol !== "https:" &&
      !(site.protocol === "http:" && site.hostname === "127.0.0.1")) ||
    site.username ||
    site.password ||
    site.search ||
    site.hash ||
    !Number.isSafeInteger(tenant) ||
    tenant <= 0
  )
    throw Error("Invalid organization login configuration");
  const backend = site.href.replace(/\/$/, "");
  const challenges = new Map();
  let active = 0;
  async function native(path, body, token) {
    if (active >= 32) throw busy();
    active++;
    try {
      const headers = { "X-Version": "v3", "X-Tenant-Id": String(tenant) };
      if (body) headers["Content-Type"] = "application/json";
      if (token) headers["X-Access-Token"] = token;
      const response = await request(backend + path, {
        method: body ? "POST" : "GET",
        headers,
        redirect: "error",
        cache: "no-store",
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 429) throw busy();
      if (!response.ok) throw unavailable();
      return await response.json();
    } catch (error) {
      if (error instanceof PasswordLoginError) throw error;
      throw unavailable();
    } finally {
      active--;
    }
  }
  async function revoke(token) {
    try {
      await native("/sys/logout", {}, token);
    } catch {
      /* the app session is already closed */
    }
  }
  async function captcha() {
    const now = Date.now();
    for (const [key, until] of challenges)
      if (until <= now) challenges.delete(key);
    if (challenges.size >= 1024) throw busy();
    const checkKey = randomBytes(16).toString("hex");
    const data = await native("/sys/randomImage/" + checkKey);
    const image = data?.result;
    if (
      data?.success !== true ||
      typeof image !== "string" ||
      image.length > 131072 ||
      !/^data:image\/(?:jpe?g|png);base64,[a-zA-Z0-9+/]+=*$/.test(image)
    )
      throw unavailable();
    challenges.set(checkKey, now + 60_000);
    return { checkKey, image };
  }
  async function login(input) {
    if (
      !input ||
      typeof input !== "object" ||
      Object.keys(input).length !== 4 ||
      !fields.every(
        (k) => Object.hasOwn(input, k) && typeof input[k] === "string",
      ) ||
      !input.username.trim() ||
      input.username.length > 128 ||
      !input.password ||
      input.password.length > 512 ||
      !/^[a-zA-Z0-9]{4}$/.test(input.captcha) ||
      !keyPattern.test(input.checkKey)
    )
      throw new PasswordLoginError(400, "请输入账号、密码和四位验证码。");
    const { password, captcha, checkKey } = input;
    const until = challenges.get(checkKey);
    challenges.delete(checkKey);
    if (!until || until <= Date.now())
      throw new PasswordLoginError(400, "验证码已过期，请更换后重试。");
    const result = await native("/sys/login", {
      username: input.username.trim(),
      password,
      captcha,
      checkKey,
    });
    if (result?.success !== true) {
      if (result?.code === 412)
        throw new PasswordLoginError(401, "验证码错误或已过期，请重试。");
      if (
        result?.code === 429 ||
        String(result?.message).includes("登录失败次数过多")
      )
        throw busy();
      throw new PasswordLoginError(401, "账号或密码错误，或账号已停用。");
    }
    const token = result.result?.token;
    if (typeof token !== "string" || !/^[!-~]{1,4096}$/.test(token))
      throw unavailable();
    if (String(result.result?.userInfo?.loginTenantId) !== String(tenant)) {
      await revoke(token);
      throw new PasswordLoginError(403, "当前组织不匹配，请检查所属组织。");
    }
    return token;
  }
  return { captcha, login, revoke };
}
