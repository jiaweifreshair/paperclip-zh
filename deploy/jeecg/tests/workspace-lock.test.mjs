import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const { parse } = createRequire(import.meta.url)("yaml");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path) => readFileSync(root + path, "utf8");

test("every installable Paperclip workspace is locked, including the organization plugin", () => {
  const { packages } = parse(read("pnpm-workspace.yaml"));
  const lock = parse(read("pnpm-lock.yaml"));
  const include = packages.filter((p) => !p.startsWith("!"));
  const exclude = packages.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
  const manifests = globSync(include.map((p) => p + "/package.json"), {
    cwd: root,
    exclude: exclude.flatMap((p) => [p, p + "/package.json"]),
  });
  const names = [".", ...manifests.map((p) => p.replaceAll("\\", "/").slice(0, -13))];
  const org = "packages/plugins/plugin-zhimai-org";
  assert.ok(names.includes(org));
  assert.deepEqual(names.filter((name) => !lock.importers[name]), []);
  const plugin = JSON.parse(read(org + "/package.json"));
  const pinned = lock.importers[org].devDependencies;
  for (const [dep, version] of Object.entries(plugin.devDependencies)) {
    assert.equal(pinned[dep]?.specifier, version, dep);
    const entry = pinned[dep].version;
    if (dep === "@paperclipai/plugin-sdk") assert.equal(entry, "link:../sdk");
    else assert.ok(lock.snapshots[dep + "@" + entry], dep);
  }
});
