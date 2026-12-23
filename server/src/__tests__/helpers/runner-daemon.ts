import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Resolve a real native binary on a cold checkout. Every CI shard is isolated,
// and an unrelated suite's build cannot be a prerequisite for these tests.
export async function buildTestRunnerDaemon() {
  const root = fileURLToPath(new URL("../../../../packages/paperclip-runner/", import.meta.url));
  await promisify(execFile)("cargo", [
    "build", "--release", "--locked", "--manifest-path", join(root, "runner/Cargo.toml"),
    "-p", "paperclip-runner-core", "--bin", "paperclip-runnerd",
  ], { cwd: root, timeout: 600_000, maxBuffer: 8 * 1024 * 1024 });
  return join(root, "runner/target/release", process.platform === "win32" ? "paperclip-runnerd.exe" : "paperclip-runnerd");
}
