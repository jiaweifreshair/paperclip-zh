import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  rename,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { createClientReleases } from "./client-releases.mjs";

const base = "/api/zhimai/client-releases";
const source = Buffer.from("test fixture");
const current = "0.177.1";
const release = {
  version: current,
  filename: "Zhimai-0.177.1-macos-arm64.dmg",
  channel: "beta",
  platform: "macos",
  arch: "arm64",
  size: source.length,
  sha256: createHash("sha256").update(source).digest("hex"),
  notes: "测试版",
  publishedAt: "2026-01-01T00:00:00.000Z",
  developerIdSigned: false,
  notarized: false,
  published: true,
};
const path = "/" + current + "/" + release.filename;

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "zhimai-releases-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const companyId = randomUUID();
  const index = (releases, override) =>
    writeFile(
      join(root, "index.json"),
      JSON.stringify({ companyId, current, releases, ...override }),
    );
  const add = async (item) => {
    const dir = join(root, item.version);
    await mkdir(dir);
    await writeFile(join(dir, item.filename), source);
  };
  await add(release);
  await index([release]);
  const serve = createClientReleases({ root, companyId });
  async function request(url, options = {}) {
    const chunks = [],
      headers = {};
    const res = new Writable({
      write(chunk, _enc, done) {
        chunks.push(chunk);
        done();
      },
    });
    res.setHeader = (key, value) => {
      headers[key.toLowerCase()] = String(value);
    };
    await serve(
      {
        url,
        method: "GET",
        headers: {},
        zhimaiReleaseCompanyId: companyId,
        ...options,
      },
      res,
    );
    return {
      status: res.statusCode,
      headers,
      body: Buffer.concat(chunks).toString(),
    };
  }
  return { root, request, index, add };
}

test("require an authenticated company and read-only methods on both routes", async (t) => {
  const { index, request } = await setup(t);
  for (const url of [base, base + path]) {
    for (const id of [undefined, randomUUID()]) {
      const res = await request(url, { zhimaiReleaseCompanyId: id });
      assert.equal(res.status, 403);
      assert(!res.body.includes(release.filename));
    }
    const post = await request(url, { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, "GET, HEAD");
  }
  await index([release], { companyId: randomUUID() });
  assert.equal((await request(base)).status, 403);
  assert.equal((await request(path)).status, 403);
});

test("only published metadata, explicit current including rollbacks, and same-origin URLs", async (t) => {
  const { request, add, index } = await setup(t);
  const newer = {
    ...release,
    version: "0.180.0-beta.1",
    publishedAt: "2026-02-01T01:01:01Z",
  };
  const draft = { ...release, version: "0.181.0", published: false };
  const future = {
    ...release,
    version: "0.182.0",
    publishedAt: "2999-01-01T00:00:00Z",
  };
  for (const item of [newer, draft, future]) await add(item);
  await index([
    { ...release, privateField: "private", url: "https://example.invalid" },
    draft,
    future,
    newer,
  ]);
  const list = await request(base);
  assert.equal(list.status, 200);
  assert.deepEqual(JSON.parse(list.body), {
    current,
    releases: [
      { ...newer, url: base + "/" + newer.version + "/" + newer.filename },
      { ...release, url: base + path },
    ],
  });
  assert.match(list.headers["cache-control"], /no-store/);
  const head = await request("/", { method: "HEAD" });
  assert.equal(head.body, "");
  assert.equal(
    Number(head.headers["content-length"]),
    Buffer.byteLength(list.body),
  );
  for (const item of [draft, future])
    assert.equal(
      (await request("/" + item.version + "/" + item.filename)).status,
      404,
    );
  await index([newer, release], { current: newer.version });
  assert.equal(JSON.parse((await request("/")).body).current, newer.version);
});

test("download only exact URLs, handle HEAD, single ranges, and If-Range", async (t) => {
  const { request } = await setup(t);
  const full = await request(base + path);
  assert.equal(full.status, 200);
  assert.equal(full.body, source.toString());
  assert.equal(
    full.headers["content-disposition"],
    'attachment; filename="' + release.filename + '"',
  );
  assert.equal(full.headers["accept-ranges"], "bytes");
  const head = await request(path, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body, "");
  assert.equal(head.headers["content-length"], String(source.length));
  for (const [range, expected] of [
    ["0-0", "t"],
    ["1-3", "est"],
    ["5-", "fixture"],
    ["-3", "ure"],
    ["10-99", "re"],
  ]) {
    const part = await request(path, {
      headers: { range: "bytes=" + range, "if-range": head.headers.etag },
    });
    assert.equal(part.status, 206);
    assert.equal(part.body, expected);
    assert.equal(Number(part.headers["content-length"]), expected.length);
    assert.match(part.headers["content-range"], /^bytes \d+-\d+\/12$/);
  }
  const changed = await request(path, {
    headers: { range: "bytes=0-0", "if-range": '"old"' },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.body, source.toString());
  for (const range of ["12-", "-0", "6-4", "1-2,4-5", "1-2X", "--1", "-"]) {
    const res = await request(path, { headers: { range: "bytes=" + range } });
    assert.equal(res.status, 416);
    assert.equal(res.headers["content-range"], "bytes */12");
  }
  for (const bad of [
    "/../index.json",
    "/%2e%2e/index.json",
    "//" + current + "/" + release.filename,
    path + "/",
    path + "%00",
    path + ".bak",
    "/" + current + "/..%2Findex.json",
  ]) {
    assert.equal((await request(bad)).status, 404);
  }
});

test("reject corrupt metadata, never follow symlinks or serve changed bytes after verification", async (t) => {
  const { request, root, index } = await setup(t);
  for (const extra of [
    { filename: "../test.dmg" },
    { notarized: true },
    { size: 1 },
    { sha256: "0".repeat(64) },
  ]) {
    await index([{ ...release, ...extra }]);
    assert.equal((await request("/")).status, 503);
    assert.notEqual((await request(path)).status, 200);
  }
  await index([release, release]);
  assert.equal((await request("/")).status, 503);
  await index([release]);
  assert.equal((await request(path)).status, 200);
  const local = join(root, path);
  await writeFile(local, Buffer.alloc(source.length));
  assert.equal((await request(path)).status, 503);
  await writeFile(local, source);
  for (const target of [local, join(root, current), join(root, "index.json")]) {
    await rename(target, target + ".orig");
    await symlink(target + ".orig", target);
    assert.equal((await request(path)).status, 503);
    await rm(target);
    await rename(target + ".orig", target);
  }
});

test("concurrent downloads have independent offsets and a withdrawal takes effect on the next request", async (t) => {
  const { request, index } = await setup(t);
  const result = await Promise.all([
    request(base),
    ...Array.from(source, (_byte, i) =>
      request(path, { headers: { range: "bytes=" + i + "-" + i } }),
    ),
  ]);
  assert.equal(result[0].status, 200);
  assert.equal(
    result
      .slice(1)
      .map((r) => r.body)
      .join(""),
    source.toString(),
  );
  await index([{ ...release, published: false }], { current: null });
  assert.deepEqual(JSON.parse((await request(base)).body), {
    current: null,
    releases: [],
  });
  assert.equal((await request(path)).status, 404);
});
