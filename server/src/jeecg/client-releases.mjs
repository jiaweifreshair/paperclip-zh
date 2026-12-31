// The organization gateway verifies the session before setting zhimaiReleaseCompanyId.
// Keep the trusted publisher's files outside every web root. Replace index.json atomically.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";

const base = "/api/zhimai/client-releases";
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const versionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/;
const filenamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,160}\.(?:dmg|zip)$/;

function requireValid(condition) {
  if (!condition) throw new Error("Invalid release");
}

async function readIndex(root) {
  requireValid((await lstat(root)).isDirectory());
  const file = await open(join(root, "index.json"), flags);
  try {
    const stat = await file.stat();
    requireValid(stat.isFile() && stat.size <= 1024 * 1024);
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

// Project only known, validated fields. Never serve URLs or filesystem paths from the index.
function catalog(index) {
  requireValid(Array.isArray(index.releases));
  const seen = new Set();
  const releases = [];
  const now = Date.now();
  for (const release of index.releases) {
    if (release?.published !== true) continue;
    const {
      version,
      channel,
      platform,
      arch,
      size,
      publishedAt,
      notes,
      developerIdSigned,
      notarized,
      sha256,
      filename,
    } = release;
    requireValid(
      typeof version === "string" &&
        version.length <= 80 &&
        versionPattern.test(version) &&
        !seen.has(version) &&
        typeof filename === "string" &&
        filenamePattern.test(filename) &&
        ["stable", "beta", "internal"].includes(channel) &&
        platform === "macos" &&
        ["arm64", "x64", "universal"].includes(arch) &&
        typeof publishedAt === "string" &&
        Number.isFinite(Date.parse(publishedAt)) &&
        typeof notes === "string" &&
        notes.length <= 8192 &&
        typeof developerIdSigned === "boolean" &&
        typeof notarized === "boolean" &&
        (!notarized || developerIdSigned) &&
        typeof sha256 === "string" &&
        /^[a-f0-9]{64}$/.test(sha256) &&
        Number.isSafeInteger(size) &&
        size > 0,
    );
    seen.add(version);
    if (Date.parse(publishedAt) > now) continue;
    releases.push({
      version,
      channel,
      platform,
      arch,
      size,
      publishedAt,
      notes,
      developerIdSigned,
      notarized,
      sha256,
      filename,
      published: true,
      url: base + "/" + version + "/" + filename,
    });
  }
  releases.sort(
    (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
  );
  const current = index.current;
  requireValid(
    current === null || releases.some((item) => item.version === current),
  );
  return { current, releases };
}

const identity = (s) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of file.createReadStream({
    start: 0,
    autoClose: false,
  }))
    hash.update(chunk);
  return hash.digest("hex");
}

// Hash once per immutable file identity. Serve from that same opened descriptor,
// including for byte ranges, so a renamed path cannot swap in unverified bytes.
async function verified(root, item, cache) {
  const dir = join(root, item.version);
  requireValid((await lstat(dir)).isDirectory());
  const file = await open(join(dir, item.filename), flags);
  try {
    const info = await file.stat({ bigint: true });
    requireValid(info.isFile() && info.size === BigInt(item.size));
    const id = identity(info);
    let check = cache.get(item.url);
    if (check?.id !== id) {
      check = { id, promise: digest(file) };
      cache.set(item.url, check);
      if (cache.size > 256) cache.delete(cache.keys().next().value);
    }
    const actual = await check.promise;
    requireValid(
      actual === item.sha256 &&
        identity(await file.stat({ bigint: true })) === id,
    );
    return file;
  } catch (error) {
    cache.delete(item.url);
    await file.close();
    throw error;
  }
}

function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const left = Number(match[1]),
    right = Number(match[2]);
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right)) return null;
  const start = match[1] ? left : Math.max(0, size - right);
  const end = match[1] && match[2] ? Math.min(size - 1, right) : size - 1;
  return start <= end ? { start, end } : null;
}

export function createClientReleases({ root, companyId }) {
  requireValid(
    isAbsolute(root) && typeof companyId === "string" && companyId.trim(),
  );
  const cache = new Map();
  return async function clientReleases(req, res) {
    res.setHeader("Cache-Control", "private, no-store, no-transform");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    const head = req.method === "HEAD";
    function finish(status, data) {
      res.statusCode = status;
      const body = data ? JSON.stringify(data) : "";
      if (data)
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Length", Buffer.byteLength(body));
      res.end(head ? undefined : body);
    }
    if (req.zhimaiReleaseCompanyId !== companyId) return finish(403);
    if (!head && req.method !== "GET") {
      res.setHeader("Allow", "GET, HEAD");
      return finish(405);
    }
    try {
      const index = await readIndex(root);
      if (index.companyId !== companyId) return finish(403);
      const data = catalog(index);
      const raw = req.url.split("?", 1)[0];
      const path =
        raw === base || raw.startsWith(base + "/")
          ? raw.slice(base.length)
          : raw;
      if (path === "" || path === "/") {
        for (const item of data.releases)
          await (await verified(root, item, cache)).close();
        return finish(200, data);
      }
      const item = data.releases.find((r) => r.url === base + path);
      if (!item) return finish(404);
      const file = await verified(root, item, cache);
      try {
        const { size, filename, sha256 } = item;
        const etag = '"' + sha256 + '"';
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("ETag", etag);
        const { range, "if-range": ifRange } = req.headers;
        const partial =
          !head && range !== undefined && (!ifRange || ifRange === etag);
        const span = partial
          ? byteRange(range, size)
          : { start: 0, end: size - 1 };
        if (!span) {
          res.setHeader("Content-Range", "bytes */" + size);
          return finish(416);
        }
        const { start, end } = span;
        res.statusCode = partial ? 206 : 200;
        if (partial)
          res.setHeader(
            "Content-Range",
            "bytes " + start + "-" + end + "/" + size,
          );
        res.setHeader("Content-Length", end - start + 1);
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="' + filename + '"',
        );
        if (head) return res.end();
        await pipeline(file.createReadStream({ start, end }), res);
      } finally {
        await file.close();
      }
    } catch {
      if (res.headersSent || res.destroyed) return res.destroy();
      finish(503, { error: "安装包暂时不可用，请稍后重试。" });
    }
  };
}
