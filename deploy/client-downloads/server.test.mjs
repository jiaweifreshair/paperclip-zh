import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { downloadServer } from "./server.mjs";
const task = "__Host-zm_tasks=" + "b".repeat(64),
  admin = "__Host-zm_org=" + "a".repeat(64);
test("organization sessions and authenticated version lifecycle", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zm-download-"));
  const config = { companyId: randomUUID(), tenant: 1001, prefix: "ZM", root };
  const file = join(root, "settings.json");
  await writeFile(file, JSON.stringify(config));
  const args = [
    fileURLToPath(new URL("./manage.py", import.meta.url)),
    "--config",
    file,
  ];
  const manage = (...cmd) =>
    spawnSync("python3", [...args, ...cmd], { encoding: "utf8" }).status;
  const source = Buffer.from("fixture-macos-internal"),
    sha = createHash("sha256").update(source).digest("hex");
  const publish = async (version, digest = sha) => {
    const name = join(root, "Zhimai-" + version + "-macos-arm64.zip");
    await writeFile(name, source);
    return manage(
      "publish",
      version,
      name,
      "--sha256",
      digest,
      "--notes",
      "仅供测试",
    );
  };
  let identity = {
    companyId: config.companyId,
    tenant: config.tenant,
    prefix: config.prefix,
    person: "demo",
  };
  const calls = [];
  const server = downloadServer(config, async (url, init) => {
    calls.push([url, init.headers.Cookie]);
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Origin, "https://org.humguard.com");
    assert.equal(init.redirect, "error");
    if (!identity) return new Response(null, { status: 401 });
    return Response.json(identity);
  });
  t.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const api = "/api/zhimai/client-releases";
  const get = (path = api, cookie = task, headers = {}) =>
    fetch(base + path, { headers: { cookie, ...headers } });
  for (const file of [
    "/client-downloads",
    "/client-downloads/client.css",
    "/client-downloads/client.js",
  ])
    assert.equal((await get(file, "")).status, 200);
  assert.equal((await get(api, "")).status, 401);
  assert.equal((await get(api, admin + "; " + admin)).status, 401);
  assert.equal(
    (await get(api, task, { "Sec-Fetch-Site": "cross-site" })).status,
    403,
  );
  assert.equal(
    (await get(api, task, { authorization: "Bearer invalid" })).status,
    403,
  );
  assert.equal(calls.length, 0);
  assert.notEqual(await publish("0.177.1", "0".repeat(64)), 0);
  assert.equal(await publish("0.177.1"), 0);
  assert.notEqual(await publish("0.177.1"), 0);
  const first = await (await get(api, admin + "; extraneous=private")).json();
  assert.deepEqual(calls.at(-1), [
    "http://127.0.0.1:46375/api/organization-profile",
    admin,
  ]);
  assert.equal(first.current, "0.177.1");
  const url = first.releases[0].url;
  assert.deepEqual(Buffer.from(await (await get(url)).arrayBuffer()), source);
  assert.deepEqual(calls.at(-1), [
    "http://127.0.0.1:46375/nuphos-api/organization-profile",
    task,
  ]);
  assert.equal((await get(url, "")).status, 401);
  assert.equal((await get(url, task, { range: "bytes=1-4" })).status, 206);
  assert.equal(await publish("0.177.2"), 0);
  assert.notEqual(manage("withdraw", "0.177.2"), 0);
  assert.equal(manage("current", "0.177.1"), 0);
  assert.equal(manage("withdraw", "0.177.2"), 0);
  assert.deepEqual(await (await get()).json(), first);
  assert.equal(manage("restore", "0.177.2"), 0);
  assert.equal((await (await get()).json()).releases.length, 2);
  identity.tenant = 8;
  assert.equal((await get(url)).status, 403);
  identity.tenant = 1001;
  identity.companyId = randomUUID();
  assert.equal((await get(url)).status, 403);
  identity = null;
  assert.equal((await get(url)).status, 401);
});
