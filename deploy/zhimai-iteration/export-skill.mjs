// Package the skill with portable, dependency-free MCP entrypoints.
import { readFileSync, writeFileSync } from "node:fs";
import { createZipArchive } from "../../ui/src/lib/zip.ts";
import { catalogFiles } from "./blueprint.mjs";
const dest = process.argv[2];
if (!dest || process.argv.length !== 3)
  throw Error("Expected one new output ZIP");
const files = {};
const copy = (target, path) => {
  files[target] = readFileSync(new URL(path, import.meta.url), "utf8");
};
for (const path of [
  "zhimai-codex@.service",
  "runner.env.example",
  "zhimai-engineering@.service",
  "engineering.env.example",
])
  copy("assets/server/" + path, "server/" + path);
for (const path of [
  "SKILL.md",
  "README.md",
  "references/project-template.json",
  "scripts/configure.mjs",
  "scripts/mcp.mjs",
  "scripts/server-job.mjs",
  "scripts/engineering-job.mjs",
  "references/engineering.md",
  "references/server.md",
  "references/connection.md",
  "references/development.md",
  "references/codex.md",
  "references/example.json",
]) {
  copy(path, "../../skills/paperclip-zh-configure/" + path);
}
for (const path of [
  "blueprint.mjs",
  "blueprint.test.mjs",
  "team.json",
  "routine.json",
  "multica-sources.json",
  "method-skills.json",
  "pstack/manifest.json",
  "pstack/LICENSE",
  "workflow.mjs",
  "assign-skills.mjs",
  "import-client.mjs",
  "mcp.mjs",
  "codex-worker.mjs",
  "engineering-97api.mjs",
  "codex-cli.mjs",
  "dev-loop.mjs",
  "dev-schema.mjs",
  "dev-test.mjs",
  "stdio.mjs",
]) {
  copy("assets/deploy/zhimai-iteration/" + path, path);
}
copy(
  "assets/deploy/validate-org-flow-pack.mjs",
  "../validate-org-flow-pack.mjs",
);
const router = "packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs";
copy("assets/" + router, "../../" + router);
copy("assets/ui/src/lib/zip.ts", "../../ui/src/lib/zip.ts");
copy(
  "assets/packages/shared/src/portability-zip.ts",
  "../../packages/shared/src/portability-zip.ts",
);
files["assets/skills/paperclip-zh-configure/references/example.json"] =
  files["references/example.json"];
files["assets/deploy/zhimai-iteration/catalog.json"] =
  JSON.stringify(catalogFiles(), null, 2) + "\n";
writeFileSync(dest, createZipArchive(files, "paperclip-zh-configure"), {
  flag: "wx",
  mode: 0o600,
});
