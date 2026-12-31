// A trusted host supplies the Codex CLI and the logged-in operator's HOME.
// Never read/copy its credentials or give this CLI the checkout as a cwd.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, lstat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";

const editSchema = {
  type: "object",
  additionalProperties: false,
  properties: { before: { type: "string" }, after: { type: "string" } },
  required: ["before", "after"],
};
const adviceList = {
  type: "array",
  maxItems: 6,
  items: { type: "string", minLength: 1, maxLength: 300 },
};
const reviewSchema = {
  type: "object",
  description:
    "仅用自然语言描述观察、风险和建议核查项，不给出流程结论或可执行命令。",
  additionalProperties: false,
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 1000 },
    risks: adviceList,
    checks: adviceList,
  },
  required: ["summary", "risks", "checks"],
};
const versionPattern = /^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const failed = "Codex 执行未完成，已暂停。请检查本机版本、权限和登录状态。";
const login = "Codex 未确认通过 ChatGPT 登录，已暂停。";
const quota = "Codex 额度受限，已暂停。";
const timeout = "Codex 执行超时，已暂停。";
const malformed = "Codex 未返回有效的单次替换，已暂停。";
const malformedReview = "Codex 未返回有效的审查建议，已暂停。";
const invalid = "需要宿主提供受信任的 Codex 绝对路径、用户目录和有效输入。";
class CliError extends Error {}
export function safeCliError(error) {
  return error instanceof CliError ? error.message : undefined;
}

async function isolated({ binary, home }, fn) {
  let cwd;
  try {
    if (
      !isAbsolute(binary) ||
      !isAbsolute(home) ||
      binary.includes("\0") ||
      home.includes("\0")
    )
      throw new CliError(invalid);
    cwd = await mkdtemp(join(tmpdir(), "zhimai-codex-"));
    const env = {
      HOME: home,
      PATH: "/usr/local/bin:/usr/bin:/bin",
      TMPDIR: cwd,
    };
    const run = (args, stdin) =>
      new Promise((resolve, reject) => {
        const child = execFile(
          binary,
          args,
          {
            cwd,
            env,
            shell: false,
            timeout: stdin === undefined ? 10_000 : 120_000,
            maxBuffer: 1024 * 1024,
            killSignal: "SIGKILL",
            encoding: "utf8",
          },
          (err, stdout, stderr) => {
            if (!err) return resolve({ stdout, stderr });
            // ChildProcess errors can contain its command line and output. Do
            // not return them to the MCP process or use another provider here.
            if (err.killed) return reject(new CliError(timeout));
            if (
              /\b(?:quota|usage limit|rate limit|credits? exhausted|rate_limit_exceeded|insufficient_quota)\b|额度|用量上限/i.test(
                stderr,
              )
            )
              return reject(new CliError(quota));
            reject(new CliError(failed));
          },
        );
        child.stdin.on("error", () => {
          child.kill("SIGKILL");
          reject(new CliError(failed));
        });
        child.stdin.end(stdin);
      });
    return await fn(run, cwd);
  } catch (err) {
    throw err instanceof CliError ? err : new CliError(failed);
  } finally {
    if (cwd)
      try {
        await rm(cwd, { force: true, recursive: true });
      } catch {
        throw new CliError(failed);
      }
  }
}
async function status(run) {
  const result = { version: "", authenticated: false };
  try {
    const { stdout } = await run(["--version"]);
    const match = versionPattern.exec(stdout.trim());
    if (!match) return result;
    result.version = match[1];
    const loginStatus = await run(["login", "status"]);
    // Different releases print status on stderr or stdout. Permit only one
    // unambiguous result. Ignore the bundled CLI's known PATH alias warning.
    const lines = [loginStatus.stdout, loginStatus.stderr]
      .flatMap((value) => value.trim().split(/\r?\n/))
      .filter(
        (line) =>
          line &&
          line !==
            "WARNING: proceeding, even though we could not create PATH aliases: Operation not permitted (os error 1)",
      );
    result.authenticated =
      lines.length === 1 && lines[0] === "Logged in using ChatGPT";
  } catch {
    /* No executable, unknown login and process errors fail closed. */
  }
  return result;
}

export async function codexStatus({ binary, home }) {
  try {
    return await isolated({ binary, home }, status);
  } catch {
    return { version: "", authenticated: false };
  }
}

function isEdit(e) {
  return (
    typeof e.before === "string" &&
    typeof e.after === "string" &&
    e.before.trim() &&
    e.before !== e.after &&
    !e.before.includes("\0") &&
    !e.after.includes("\0")
  );
}

function isAdviceText(value, limit) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Array.from(value).length <= limit
  );
}

function isAdviceList(values) {
  return (
    Array.isArray(values) &&
    values.length <= adviceList.maxItems &&
    values.every((item) => isAdviceText(item, adviceList.items.maxLength))
  );
}

function isReview({ summary, risks, checks }) {
  return (
    isAdviceText(summary, reviewSchema.properties.summary.maxLength) &&
    isAdviceList(risks) &&
    isAdviceList(checks)
  );
}

async function readResult(file, schema, validate, errorMessage) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 512 * 1024) throw new Error();
    const value = JSON.parse(await readFile(file, "utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== schema.required.length ||
      !schema.required.every((key) => Object.hasOwn(value, key)) ||
      !validate(value)
    )
      throw new Error();
    return value;
  } catch {
    throw new CliError(errorMessage);
  }
}

async function structuredReply(
  { binary, home, prompt },
  schema,
  validate,
  errorMessage,
) {
  if (
    typeof prompt !== "string" ||
    !prompt.trim() ||
    Buffer.byteLength(prompt) > 256 * 1024 ||
    prompt.includes("\0")
  )
    throw new CliError(invalid);
  return isolated({ binary, home }, async (run, cwd) => {
    const input = join(cwd, "schema.json"),
      output = join(cwd, "result.json");
    await writeFile(input, JSON.stringify(schema), { flag: "wx", mode: 0o600 });
    if (!(await status(run)).authenticated) throw new CliError(login);
    await run(
      [
        "exec",
        "--ephemeral",
        "--ignore-user-config",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--web-search",
        "disabled",
        "--no-subagents",
        "--no-read-memories",
        "--effort",
        "low",
        "-c",
        'forced_login_method="chatgpt"',
        "-c",
        'model_provider="openai"',
        ...[
          "shell_tool",
          "unified_exec",
          "shell_snapshot",
          "multi_agent_v2",
          "apps",
          "plugins",
          "computer_use",
          "memories",
        ].flatMap((f) => ["--disable", f]),
        "--output-schema",
        input,
        "--output-last-message",
        output,
        "-",
      ],
      prompt,
    );
    return readResult(output, schema, validate, errorMessage);
  });
}

export async function codexEdit(options) {
  return structuredReply(options, editSchema, isEdit, malformed);
}

export async function codexReview(options) {
  return structuredReply(options, reviewSchema, isReview, malformedReview);
}
