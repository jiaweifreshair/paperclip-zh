// A read-only companion to the managed Jeecg deployment. No database, token
// storage or login endpoint. Access is resolved again on each file/range GET.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createClientReleases } from "../../server/src/jeecg/client-releases.mjs";

const board = "http://127.0.0.1:46375";
const site = "https://org.humguard.com";
const api = "/api/zhimai/client-releases";
const sessions = [
  ["__Host-zm_org", "/api/organization-profile"],
  ["__Host-zm_tasks", "/nuphos-api/organization-profile"],
];
const pages = new Map([
  ["/client-downloads", ["index.html", "text/html"]],
  ["/client-downloads/", ["index.html", "text/html"]],
  ["/client-downloads/entry.js", ["entry.js", "text/javascript"]],
  ["/client-downloads/client.js", ["client.js", "text/javascript"]],
  ["/client-downloads/client.css", ["client.css", "text/css"]],
]);

async function sessionStatus(req, config, request) {
  const pairs = (req.headers.cookie || "").split(/;[ \t]*/);
  for (const [name, route] of sessions) {
    const matches = pairs.filter((s) => s.startsWith(name + "="));
    if (
      matches.length !== 1 ||
      !/^[a-f0-9]{64}$/.test(matches[0].slice(name.length + 1))
    )
      continue;
    const r = await request(board + route, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        Origin: site,
        Cookie: matches[0],
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (r.status === 401 || r.status === 403) {
      await r.body?.cancel();
      continue;
    }
    if (r.status !== 200) {
      await r.body?.cancel();
      return 503;
    }
    const identity = await r.json();
    if (
      identity.companyId !== config.companyId ||
      identity.tenant !== config.tenant ||
      identity.prefix !== config.prefix ||
      !identity.person
    )
      return 403;
    return 200;
  }
  return 401;
}

export function downloadServer(config, request = fetch) {
  const { companyId, tenant, prefix, root } = config;
  if (
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(companyId) ||
    !Number.isSafeInteger(tenant) ||
    tenant < 1 ||
    !/^[A-Z0-9]{1,15}$/.test(prefix)
  )
    throw Error("缺少组织配置");
  const release = createClientReleases({ root, companyId });
  const resources = new Map(
    Array.from(pages, ([path, [file, type]]) => [
      path,
      [readFileSync(new URL("./public/" + file, import.meta.url)), type],
    ]),
  );
  return createServer(async (req, res) => {
    const stop = (code) => {
      res.statusCode = code;
      res.end();
    };
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      if (!["GET", "HEAD"].includes(req.method)) {
        res.setHeader("Allow", "GET, HEAD");
        return stop(405);
      }
      const path = req.url.split("?")[0];
      if (resources.has(path)) {
        const [body, mime] = resources.get(path);
        res.writeHead(200, {
          "Content-Type": mime + "; charset=utf-8",
          "Content-Length": body.length,
        });
        return res.end(req.method === "HEAD" ? undefined : body);
      }
      if (path !== api && !path.startsWith(api + "/")) return stop(404);
      if (
        req.headers.authorization ||
        req.headers["x-access-token"] ||
        (req.headers.origin && req.headers.origin !== site) ||
        ["cross-site", "same-site"].includes(req.headers["sec-fetch-site"])
      )
        return stop(403);
      const code = await sessionStatus(req, config, request);
      if (code !== 200) return stop(code);
      req.zhimaiReleaseCompanyId = companyId;
      await release(req, res);
    } catch {
      if (!res.headersSent) stop(503);
      else res.destroy();
    }
  });
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const config = JSON.parse(readFileSync("/etc/zhimai-downloads.json", "utf8"));
  downloadServer(config).listen(46379, "127.0.0.1");
}
