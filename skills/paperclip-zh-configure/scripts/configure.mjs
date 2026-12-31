// Also usable from a skill host without a persistent MCP connection.
// All board operations go through the same stdio tools as an MCP client.
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
const portable = new URL("../assets/", import.meta.url);
const root = existsSync(new URL("deploy/zhimai-iteration/mcp.mjs", portable))
  ? portable
  : new URL("../../../", import.meta.url);
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const [cmd, file, out, extra] = process.argv.slice(2);
const help =
  "Usage: node scripts/configure.mjs self-test | engineering-status | engineering-preview job.json | engineering-run job.json approved-digest | skills | plan request.json new-dir | flow request.json ids.json new-dir | preview request.json | create request.json approved-digest | assign-preview bindings.json | assign bindings.json approved-digest | dev-status [caseId] | dev-test | dev-preview change.json | dev-apply change.json approved-digest";
const approved = [
  "create",
  "assign",
  "dev-apply",
  "codex-run",
  "engineering-run",
].includes(cmd);
const argCounts = {
  "self-test": [0],
  "engineering-status": [0],
  "engineering-preview": [1],
  "engineering-run": [2],
  "codex-status": [0],
  "codex-preview": [1],
  "codex-run": [2],
  skills: [0],
  plan: [2],
  flow: [3],
  preview: [1],
  create: [2],
  "assign-preview": [1],
  assign: [2],
  "dev-status": [0, 1],
  "dev-test": [0],
  "dev-preview": [1],
  "dev-apply": [2],
};
if (
  !Object.hasOwn(argCounts, cmd) ||
  !argCounts[cmd].includes(process.argv.length - 3) ||
  (approved && !/^[0-9a-f]{64}$/.test(out))
)
  throw Error(help);
// Never use a real tenant, project, working tree or token for package self-checks.
const offline =
  cmd === "self-test"
    ? {
        PAPERCLIP_PROJECT_ID: randomUUID(),
        PAPERCLIP_TEST_ROOT: fileURLToPath(root),
      }
    : null;
const child = spawn(
  process.execPath,
  [
    fileURLToPath(new URL("./mcp.mjs", import.meta.url)),
    ...(cmd.startsWith("engineering-")
      ? ["--engineering-only"]
      : cmd.startsWith("codex-")
        ? ["--codex-only"]
        : []),
  ],
  { stdio: ["pipe", "pipe", "inherit"], env: offline ?? process.env },
);
const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[
  Symbol.asyncIterator
]();
let seq = 0;
async function rpc(method, params, notification = false) {
  const id = notification ? undefined : ++seq;
  child.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
  );
  if (notification) return;
  const line = await lines.next();
  if (line.done) throw Error("MCP closed");
  const message = JSON.parse(line.value);
  if (message.id !== id || message.error) throw Error("MCP request failed");
  return message.result;
}
let safeError;
async function call(name, args = {}) {
  const response = await rpc("tools/call", {
    name: "zhimai_" + name,
    arguments: args,
  });
  if (response.isError) {
    safeError = response.content[0].text;
    throw Error("MCP tool failed");
  }
  return response.structuredContent ?? JSON.parse(response.content[0].text);
}
function write(dir, name, body) {
  writeFileSync(
    join(dir, name),
    body instanceof Uint8Array ? body : JSON.stringify(body, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
}
try {
  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    clientInfo: { name: "paperclip-zh-configure", version: "2.4.0" },
    capabilities: {},
  });
  await rpc("notifications/initialized", {}, true);
  let result;
  if (offline) {
    const { projectId, ...outcome } = await call("dev_test", {
      projectId: offline.PAPERCLIP_PROJECT_ID,
    });
    result = { ...outcome, mode: "self-test" };
    if (outcome.verdict !== "pass") process.exitCode = 1;
  } else if (cmd === "skills") result = await call("skills");
  else if (cmd === "codex-status" || cmd === "engineering-status")
    result = await call(cmd.replace("-", "_"));
  else if (cmd.startsWith("codex-") || cmd.startsWith("engineering-")) {
    const prefix = cmd.split("-")[0];
    const job = read(file);
    if (
      !job ||
      Object.keys(job).some(
        (k) => !["caseId", "expectedRev", "instruction", "review"].includes(k),
      )
    )
      throw Error(help);
    const args = {
      ...job,
      companyId: process.env.PAPERCLIP_COMPANY_ID,
      projectId: process.env.PAPERCLIP_PROJECT_ID,
    };
    result = await call(prefix + "_preview", args);
    if (cmd.endsWith("-run")) {
      if (result.digest !== out) {
        safeError = "任务、文件或授权发生变化，请重新核对。";
        throw Error("Job changed");
      }
      result = await call(prefix + "_run", {
        ...args,
        digest: out,
        approved: true,
      });
    }
  } else if (cmd.startsWith("dev-")) {
    const projectId = process.env.PAPERCLIP_PROJECT_ID;
    const scope = { companyId: process.env.PAPERCLIP_COMPANY_ID, projectId };
    if (cmd === "dev-test") {
      result = await call("dev_test", { projectId });
      if (result.verdict !== "pass") process.exitCode = 1;
    } else if (cmd === "dev-status")
      result = await call("dev_status", {
        ...scope,
        ...(file ? { caseId: file } : {}),
      });
    else {
      result = await call("dev_preview", { ...scope, change: read(file) });
      if (cmd === "dev-apply") {
        if (result.digest !== out) {
          safeError = "研发预览已改变，请重新核对当前版本和证据。";
          throw Error("Plan changed");
        }
        result = await call("dev_apply", {
          ...scope,
          digest: out,
          approved: true,
        });
      }
    }
  } else if (cmd === "plan") {
    const request = read(file);
    const checked = await call("plan", { request });
    const { blueprint } = await import(
      new URL("deploy/zhimai-iteration/blueprint.mjs", root)
    );
    const { createZipArchive } = await import(
      new URL("ui/src/lib/zip.ts", root)
    );
    const { plan, source } = blueprint(request);
    if (!isDeepStrictEqual(checked.plan, plan))
      throw Error("MCP preview mismatch");
    mkdirSync(out, { mode: 0o700 });
    write(out, "plan.json", plan);
    write(out, "source.json", source);
    write(out, "import.zip", createZipArchive(source.files, source.rootPath));
    result = {
      mode: plan.mode,
      agents: plan.agents.length,
      skills: plan.skills.length,
      project: plan.project,
      task: plan.task,
      applied: false,
    };
  } else if (cmd === "flow") {
    const { mode, applied, ...artifacts } = await call("flow", {
      request: read(file),
      ids: read(out),
    });
    mkdirSync(extra, { mode: 0o700 });
    for (const k of ["pack", "roles", "bindings", "scan", "routine"])
      write(extra, k + ".json", artifacts[k]);
    result = { mode, applied, steps: artifacts.pack.plans[0].steps.length };
  } else {
    const companyId = process.env.PAPERCLIP_COMPANY_ID;
    const opts = cmd.startsWith("assign")
      ? { bindings: read(file) }
      : { request: read(file) };
    result = await call(
      cmd.startsWith("assign") ? "assign_preview" : "preview",
      { companyId, ...opts },
    );
    if (approved) {
      if (result.digest !== out) {
        safeError = "已预览内容发生变化，本次未执行写入。";
        throw Error("Plan changed");
      }
      result = await call(cmd, { companyId, digest: out, approved: true });
    }
  }
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error(
    safeError ??
      "配置未完成，请核对输入和输出目录。若已发出创建请求，先核对管理端。",
  );
  process.exitCode = 1;
} finally {
  child.stdin.end();
}
