// One systemd instance per approved digest. The operator controls the instance,
// job and configuration. The service account may only read those files.
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const settings = [
  "PAPERCLIP_URL",
  "PAPERCLIP_COMPANY_ID",
  "PAPERCLIP_PROJECT_ID",
  "PAPERCLIP_TEST_ROOT",
  "PAPERCLIP_TEST_PROFILE",
  "PAPERCLIP_ENGINEERING_PROVIDER",
  "PAPERCLIP_ENGINEERING_OPERATOR_ID",
  "PAPERCLIP_ENGINEERING_FILE",
  "PAPERCLIP_ENGINEERING_STATE",
  "PAPERCLIP_ENGINEERING_DAILY_LIMIT",
  "PAPERCLIP_ENGINEERING_ENABLED",
  "PAPERCLIP_97API_URL",
  "PAPERCLIP_97API_MODEL",
];

function credential(directory, name) {
  const path = join(directory, name);
  const info = lstatSync(path);
  if (!info.isFile() || info.size > 8192) throw Error();
  const value = readFileSync(path, "utf8").replace(/\r?\n$/, "");
  if (!/^[\x21-\x7e]+$/.test(value)) throw Error();
  return value;
}

function approvedJob(digest) {
  const root = "/etc/zhimai-engineering";
  const jobs = join(root, "jobs");
  for (const dir of [root, jobs]) {
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
      throw Error();
  }
  const job = join(jobs, digest + ".json");
  const info = lstatSync(job);
  if (
    !info.isFile() ||
    info.uid !== 0 ||
    info.mode & 0o027 ||
    info.size === 0 ||
    info.size > 16384
  )
    throw Error();
  return job;
}

function main() {
  const [digest, ...extra] = process.argv.slice(2);
  const source = process.env;
  const directory = source.CREDENTIALS_DIRECTORY;
  if (
    extra.length ||
    !/^[a-f0-9]{64}$/.test(digest ?? "") ||
    process.getuid() === 0 ||
    source.PAPERCLIP_ENGINEERING_PROVIDER !== "97api" ||
    source.PAPERCLIP_ENGINEERING_ENABLED !== "1" ||
    source.PAPERCLIP_ENABLE_WRITES === "1" ||
    source.PAPERCLIP_ENABLE_DECISIONS === "1" ||
    settings.some((key) => !source[key]) ||
    !isAbsolute(directory ?? "")
  )
    throw Error();
  const endpoint = new URL(source.PAPERCLIP_URL);
  if (
    endpoint.protocol !== "https:" ||
    ![endpoint.origin, endpoint.origin + "/"].includes(source.PAPERCLIP_URL)
  )
    throw Error();

  const job = approvedJob(digest);
  // Do not forward unrelated credentials, CLI configuration or approval values.
  const env = Object.fromEntries(settings.map((key) => [key, source[key]]));
  env.PAPERCLIP_TOKEN = credential(directory, "board-token");
  env.PAPERCLIP_97API_KEY = credential(directory, "97api-key");
  if (env.PAPERCLIP_TOKEN === env.PAPERCLIP_97API_KEY) throw Error();
  env.PAPERCLIP_ENGINEERING_APPROVAL = digest;
  env.PAPERCLIP_ENABLE_WRITES = "0";
  env.PAPERCLIP_ENABLE_DECISIONS = "0";
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("./configure.mjs", import.meta.url)),
      "engineering-run",
      job,
      digest,
    ],
    { env, stdio: "ignore", shell: false },
  );
  if (result.status !== 0) throw Error();
}

try {
  main();
} catch {
  console.error("工程任务未完成，请核对本次授权、服务配置、凭据和执行回执。");
  process.exitCode = 1;
}
