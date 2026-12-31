import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

// Only a trusted, operator-selected checkout may be run. Never take a path,
// command, runner, test pattern or environment override from a tool call.
const directory = "deploy/zhimai-iteration";
const testFile = directory + "/blueprint.test.mjs";
// Only the operator may select a different project profile. It is passed
// directly by the host, never obtained from a plan, a case or the repository.
function testProfile(raw) {
  if (raw === undefined)
    return { name: "iteration-blueprint", tests: [testFile], minimum: 6 };
  try {
    const p = JSON.parse(raw);
    const files = (list, limit) =>
      Array.isArray(list) &&
      list.length > 0 &&
      list.length <= limit &&
      new Set(list).size === list.length &&
      list.every(
        (f) =>
          typeof f === "string" &&
          f.length <= 240 &&
          f
            .split("/")
            .every(
              (part) =>
                /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(part) &&
                part !== "node_modules",
            ),
      );
    if (
      Object.keys(p).sort().join(",") !== "inputs,minimum,name,tests" ||
      typeof p.name !== "string" ||
      !/^[a-z][a-z0-9-]{0,47}$/.test(p.name) ||
      p.name === "iteration-blueprint" ||
      !files(p.tests, 32) ||
      !files(p.inputs, 512) ||
      !p.tests.every((path) => /\.test\.(?:mjs|cjs|js|ts)$/.test(path)) ||
      !Number.isSafeInteger(p.minimum) ||
      p.minimum < 1
    )
      throw Error();
    return {
      name: p.name,
      tests: p.tests,
      inputs: p.inputs,
      minimum: p.minimum,
    };
  } catch {
    throw Error("请核对宿主项目测试清单");
  }
}

export async function fingerprint(root, profile) {
  const settings = testProfile(profile);
  if (typeof root !== "string" || !isAbsolute(root))
    throw new Error("需要宿主指定的绝对工作树路径");
  try {
    const base = await realpath(root);
    const inputs = new Set(
      settings.inputs
        ? [...settings.inputs, ...settings.tests]
        : [
            testFile,
            directory + "/blueprint.mjs",
            directory + "/mcp.mjs",
            "deploy/validate-org-flow-pack.mjs",
            "ui/src/lib/zip.ts",
            "packages/shared/src/portability-zip.ts",
            "skills/paperclip-zh-configure/references/example.json",
          ],
    );
    if (!settings.inputs) {
      // A minimal reproducer may omit these module-resolution manifests.
      for (const file of [
        "package.json",
        "ui/package.json",
        "packages/shared/package.json",
        "packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs",
        directory + "/pstack/manifest.json",
        directory + "/pstack/LICENSE",
      ]) {
        if (existsSync(join(base, file))) inputs.add(file);
      }
      // mcp.mjs imports sibling modules. Include new ones automatically, but
      // ignore other test suites so they cannot invalidate this suite's result.
      for (const name of await readdir(join(base, directory))) {
        if (/\.(mjs|json)$/.test(name) && !name.endsWith(".test.mjs"))
          inputs.add(directory + "/" + name);
      }
      for (const name of await readdir(join(base, "skills"))) {
        if (/^[a-z0-9][a-z0-9-]*$/.test(name) &&
            existsSync(join(base, "skills", name, "SKILL.md")))
          inputs.add("skills/" + name + "/SKILL.md");
      }
    }
    const hash = createHash("sha256").update(JSON.stringify(settings));
    for (const name of [...inputs].sort()) {
      const file = join(base, name);
      if ((await realpath(file)) !== file) throw new Error();
      const info = await stat(file);
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw Error();
      const content = await readFile(file);
      hash.update(JSON.stringify([name, content.length])).update(content);
    }
    return hash.digest("hex");
  } catch {
    throw new Error("无法核验本地测试输入，请检查工作树是否完整");
  }
}

function execute(root, tests, readOnly) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [
        ...(readOnly
          ? ["--permission", "--allow-fs-read=" + root, "--test-isolation=none"]
          : []),
        "--test",
        "--test-reporter=tap",
        ...tests,
      ],
      {
        cwd: root,
        env: { NO_COLOR: "1", TZ: "UTC" },
        shell: false,
        timeout: 20_000,
        killSignal: "SIGKILL",
        maxBuffer: 256 * 1024,
      },
      (error, stdout) => {
        // Assertion failures are valid QA evidence. Never return child
        // diagnostics, environment, checkout paths or source code to MCP.
        if (error && (error.code !== 1 || error.signal || error.killed))
          return reject(new Error("本地测试未能正常结束"));
        resolve({ output: stdout, exit: error ? 1 : 0 });
      },
    );
    child.stdin?.end();
  });
}

export async function runLocalTests(root, profile, { readOnly = false } = {}) {
  const { tests, name: suite, minimum } = testProfile(profile);
  const candidate = await fingerprint(root, profile);
  const { output, exit } = await execute(await realpath(root), tests, readOnly);
  if ((await fingerprint(root, profile)) !== candidate)
    throw new Error("测试期间候选版本已变化，请重新测试");

  // Node counts an empty file as one passing test named after the file.
  // Reject that placeholder and require a complete flat TAP summary.
  const summary =
    /\n1\.\.(\d+)\n# tests (\d+)\n# suites 0\n# pass (\d+)\n# fail (\d+)\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms [\d.]+\s*$/.exec(
      output,
    );
  const [, planned, total, passed, failed] = (summary ?? []).map(Number);
  const failedChecks = [...output.matchAll(/^not ok (\d+) - /gm)].map((m) =>
    Number(m[1]),
  );
  if (
    !summary ||
    total < minimum ||
    [...output.matchAll(/^ok \d+ - (.+)$/gm)].some((m) =>
      tests.includes(m[1]),
    ) ||
    total !== planned ||
    passed + failed !== total ||
    (output.match(/^ok \d+ - /gm) ?? []).length !== passed ||
    failedChecks.length !== failed ||
    failedChecks.some((i) => i < 1 || i > total) ||
    exit !== Number(failed > 0)
  )
    throw new Error("测试未完整执行，请检查测试套件及跳过项");
  return {
    candidate,
    passed,
    failed,
    total,
    failedChecks,
    verdict: failed ? "fail" : "pass",
    suite,
  };
}
