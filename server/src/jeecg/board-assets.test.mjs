import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import express from "express";
import { boardAssets } from "./board-assets.mjs";

function read(server, path, headers) {
  return new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port: server.address().port, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
}

test("managed assets negotiate encoding, preserve ranges and never cache sessions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "board-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"));
  const source = Buffer.from("console.log('智脉');\n".repeat(2048));
  const url = "/assets/index-BrEZOrho.js";
  for (const file of [url, "/assets/styles-Df3WaS8u.css", "/assets/login.js", "/index.html", "/sw.js"]) {
    await writeFile(join(root, file), source);
  }
  const app = express();
  app.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  app.use(boardAssets(root));
  app.use((_req, res) => res.send("session".repeat(1000)));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  for (const [encoding, unpack] of [["br", brotliDecompressSync], ["gzip", gunzipSync]]) {
    for (const file of [url, "/assets/styles-Df3WaS8u.css"]) {
      const response = await read(server, file, { "Accept-Encoding": encoding });
      assert.equal(response.status, 200);
      assert.match(response.headers.vary, /Accept-Encoding/i);
      assert.equal(response.headers["content-encoding"], encoding);
      assert.ok(response.data.length < source.length);
      assert.deepEqual(unpack(response.data), source);
      assert.match(response.headers["cache-control"], /immutable/);
    }
  }
  const plain = await read(server, url, { "Accept-Encoding": "identity" });
  assert.deepEqual(plain.data, source);
  const range = await read(server, url, { Range: "bytes=0-31", "Accept-Encoding": "br" });
  assert.equal(range.status, 206);
  assert.equal(range.headers["content-encoding"], undefined);
  assert.deepEqual(range.data, source.subarray(0, 32));
  for (const path of ["/", "/index.html", "/assets/login.js", "/sw.js", "/api/organization-profile", "/nuphos.html"]) {
    const res = await read(server, path, { "Accept-Encoding": "br" });
    assert.equal(res.headers["cache-control"], "no-store", path);
    assert.equal(res.headers["content-encoding"], undefined, path);
  }
  const miss = await read(server, "/assets/index-1234ABCd.js");
  assert.equal(miss.status, 404);
  assert.equal(miss.headers["cache-control"], "no-store");
});
