import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  codexEdit,
  codexReview,
  codexStatus,
  safeCliError,
} from "./codex-cli.mjs";

const prompt = 'test material\n--not-a-switch 你好 "quoted"';
const valid = { before: "a + b", after: "a - b" };

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "zhimai-fake-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const binary = join(home, "fake codex.mjs");
  const opts = join(home, "options");
  const log = join(home, "calls");
  const update = (options) =>
    writeFile(
      opts,
      JSON.stringify({
        status: "Logged in using ChatGPT",
        output: JSON.stringify(valid),
        ...options,
      }),
    );
  const calls = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
  await update({});
  await writeFile(
    binary,
    "#!" +
      process.execPath +
      "\n" +
      [
        'import {readFileSync,writeFileSync,appendFileSync} from "node:fs";',
        'const home=process.env.HOME, opts=JSON.parse(readFileSync(home+"/options"));',
        "const args=process.argv.slice(2), arg=k=>args[args.indexOf(k)+1];",
        "const event={args,cwd:process.cwd(),keys:Object.keys(process.env)};",
        'const log=()=>appendFileSync(home+"/calls",JSON.stringify(event)+"\\n");',
        'if(args[0]==="--version") {log(); console.log(opts.version??"codex-cli 0.180.0-alpha.5.1"); process.exit(0)}',
        'if(args.join(" ")==="login status"){log();console.error(opts.status);process.exit(opts.loginExit??0)}',
        'if(args[0]!=="exec") process.exit(12);',
        'event.schema=JSON.parse(readFileSync(arg("--output-schema")));',
        'event.input=readFileSync(0,"utf8"); log();',
        "if(opts.failure){console.error(opts.failure);process.exit(9)}",
        "if(opts.noFile){console.log(opts.output);process.exit(0)}",
        'writeFileSync(arg("--output-last-message"),opts.output);',
      ].join("\n"),
    { mode: 0o700 },
  );
  return { home, binary, update, calls };
}

async function assertIsolatedCall(f) {
  const calls = await f.calls();
  assert.deepEqual(
    calls.map((c) => c.args[0]),
    ["--version", "login", "exec"],
  );
  for (const c of calls) {
    assert(!c.args.includes(prompt));
    assert(
      c.keys.every((k) =>
        ["HOME", "PATH", "TMPDIR", "__CF_USER_TEXT_ENCODING"].includes(k),
      ),
    );
    assert.notEqual(c.cwd, process.cwd());
    await assert.rejects(stat(c.cwd), { code: "ENOENT" });
  }
  const { args, input, schema } = calls[2];
  for (const flag of [
    "--ephemeral",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--no-read-memories",
    "--no-subagents",
  ])
    assert(args.includes(flag));
  for (const [flag, value] of [
    ["--sandbox", "read-only"],
    ["--web-search", "disabled"],
    ["--effort", "low"],
    ["-c", 'forced_login_method="chatgpt"'],
    ["-c", 'model_provider="openai"'],
    ["--disable", "shell_tool"],
    ["--disable", "unified_exec"],
    ["--disable", "multi_agent_v2"],
  ])
    assert(
      args.some((a, i) => a === flag && args[i + 1] === value),
      flag + " " + value,
    );
  assert.equal(input, prompt);
  assert.equal(args.at(-1), "-");
  assert.equal(schema.additionalProperties, false);
  return schema;
}

test("CLI verifies ChatGPT immediately before one schema-constrained isolated edit", async (t) => {
  const f = await fixture(t);
  process.env.ZHIMAI_CLI_TEST_SENTINEL = "DO_NOT_FORWARD";
  t.after(() => {
    delete process.env.ZHIMAI_CLI_TEST_SENTINEL;
  });
  assert.deepEqual(await codexEdit({ ...f, prompt }), valid);
  const schema = await assertIsolatedCall(f);
  assert.deepEqual(schema.required, ["before", "after"]);
  assert.equal(schema.properties.before.type, "string");
  assert.equal(schema.properties.after.type, "string");
});

test("read-only review requests bounded advisory text through the same isolated CLI", async (t) => {
  const f = await fixture(t);
  const review = {
    summary: "文".repeat(1000),
    risks: Array(6).fill("险".repeat(300)),
    checks: Array(6).fill("查".repeat(300)),
  };
  await f.update({ output: JSON.stringify(review) });
  assert.deepEqual(await codexReview({ ...f, prompt }), review);
  const schema = await assertIsolatedCall(f);
  assert.deepEqual(schema.required, ["summary", "risks", "checks"]);
  assert.deepEqual(Object.keys(schema.properties), schema.required);
  assert.deepEqual(schema.properties.summary, {
    type: "string",
    minLength: 1,
    maxLength: 1000,
  });
  for (const key of ["risks", "checks"]) {
    assert.deepEqual(schema.properties[key], {
      type: "array",
      maxItems: 6,
      items: { type: "string", minLength: 1, maxLength: 300 },
    });
  }
  const minimal = { summary: "查", risks: [], checks: [] };
  await f.update({ output: JSON.stringify(minimal) });
  assert.deepEqual(await codexReview({ ...f, prompt }), minimal);
});

test("review rejects invalid advice, additional commands or verdicts, and malformed output", async (t) => {
  const f = await fixture(t);
  const review = {
    summary: "核对通知",
    risks: ["通知重复"],
    checks: ["对比通知时间"],
  };
  const bad = [
    "private diagnostic",
    null,
    valid,
    { summary: "无", risks: [] },
    { ...review, summary: 42 },
    { ...review, summary: "  " },
    { ...review, summary: "a".repeat(1001) },
    { ...review, verdict: "passed" },
    { ...review, commands: ["private diagnostic"] },
  ];
  for (const key of ["risks", "checks"]) {
    for (const value of [
      "x",
      [null],
      [""],
      ["x\0"],
      ["a".repeat(301)],
      Array(7).fill("x"),
    ]) {
      bad.push({ ...review, [key]: value });
    }
  }
  for (const value of bad) {
    await f.update({
      output: typeof value === "string" ? value : JSON.stringify(value),
    });
    await assert.rejects(
      codexReview({ ...f, prompt }),
      (err) =>
        /审查/.test(safeCliError(err)) &&
        !err.message.includes("private diagnostic"),
    );
  }
});

test("status is strict, and an old success cannot authorize a later key or unknown login", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await codexStatus(f), {
    authenticated: true,
    version: "0.180.0-alpha.5.1",
  });
  for (const opts of [
    { status: "Logged in using an API key: private diagnostic" },
    { status: "Logged in using ChatGPT\nunrecognized" },
    { status: "Not logged in" },
    { loginExit: 1 },
    { version: "unknown version" },
  ]) {
    await f.update(opts);
    assert.equal((await codexStatus(f)).authenticated, false);
    for (const method of [codexEdit, codexReview])
      await assert.rejects(
        method({ ...f, prompt }),
        (err) => !err.message.includes("private diagnostic"),
      );
  }
  assert(!(await f.calls()).some((c) => c.args[0] === "exec"));
});

test("edited text is exact, no-op, extra, empty and malformed output is rejected, and logs are never edits", async (t) => {
  const f = await fixture(t);
  const edit = { before: "  x\n", after: "" };
  await f.update({ output: JSON.stringify(edit) });
  assert.deepEqual(await codexEdit({ ...f, prompt }), edit);
  for (const opts of [
    { output: "private diagnostic" },
    { output: '{"before":"","after":"x"}' },
    { output: '{"before":"a","after":"a"}' },
    { output: '{"before":"x","after":42}' },
    { output: JSON.stringify({ ...valid, path: "untrusted" }) },
    { noFile: true },
  ]) {
    await f.update(opts);
    await assert.rejects(
      codexEdit({ ...f, prompt }),
      (err) => !err.message.includes("private diagnostic"),
    );
  }
});

for (const method of [codexEdit, codexReview])
  test(
    method.name +
      " does not retry quota failure or expose provider diagnostics",
    async (t) => {
      const f = await fixture(t);
      await f.update({ failure: "usage limit reached, private diagnostic" });
      await assert.rejects(
        method({ ...f, prompt }),
        (err) =>
          !err.message.includes("private diagnostic") &&
          /额度/.test(err.message),
      );
      assert.equal(
        (await f.calls()).filter((c) => c.args[0] === "exec").length,
        1,
      );
    },
  );

test("unusable paths and empty or oversized requests fail before any execution", async (t) => {
  const f = await fixture(t);
  for (const options of [
    { binary: "codex" },
    { home: "." },
    { prompt: "  " },
    { prompt: "a".repeat(262145) },
  ])
    for (const method of [codexEdit, codexReview])
      await assert.rejects(method({ ...f, prompt, ...options }));
  await assert.rejects(f.calls(), { code: "ENOENT" });
});
