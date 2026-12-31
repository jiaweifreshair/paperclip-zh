// One explicit, operator-approved systemd instance, one job, no listener.
// The instance name must be the exact reviewed digest. The service account
// must not control the unit, the job directory or its system manager.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function main() {
  const [digest, ...extras] = process.argv.slice(2);
  if (
    extras.length ||
    !/^[a-f0-9]{64}$/.test(digest ?? "") ||
    process.env.PAPERCLIP_CODEX_ENABLED !== "1" ||
    process.env.PAPERCLIP_ENABLE_WRITES === "1" ||
    process.env.PAPERCLIP_ENABLE_DECISIONS === "1" ||
    !process.env.CREDENTIALS_DIRECTORY ||
    !process.env.PAPERCLIP_TEST_PROFILE ||
    !process.env.PAPERCLIP_URL?.startsWith("https://") ||
    process.getuid() === 0
  )
    throw Error();
  const job = "/etc/zhimai-codex/jobs/" + digest + ".json";
  const info = statSync(job);
  if (
    info.uid !== 0 ||
    info.mode & 0o022 ||
    !info.isFile() ||
    info.size > 16384
  )
    throw Error();
  const token = readFileSync(
    join(process.env.CREDENTIALS_DIRECTORY, "board-token"),
    "utf8",
  ).trim();
  if (!/^[\x21-\x7e]+$/.test(token)) throw Error();
  const env = {
    ...process.env,
    PAPERCLIP_TOKEN: token,
    PAPERCLIP_CODEX_APPROVAL: digest,
    PAPERCLIP_ENABLE_WRITES: "0",
    PAPERCLIP_ENABLE_DECISIONS: "0",
  };
  delete env.CREDENTIALS_DIRECTORY;
  const child = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("./configure.mjs", import.meta.url)),
      "codex-run",
      job,
      digest,
    ],
    { env, stdio: ["ignore", "ignore", "inherit"] },
  );
  if (child.status !== 0) process.exitCode = 1;
}
try {
  main();
} catch {
  console.error("执行机未启动任务，请核查单次授权、服务配置和管理端授权。");
  process.exitCode = 1;
}
