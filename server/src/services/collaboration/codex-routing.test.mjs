import assert from "node:assert/strict";
import test from "node:test";
import { resolveExecution } from "./execution-config.mjs";
import { executeTeam } from "./runner.mjs";

const project = "12abcde3-416c-4000-9123-000000000001";
const other = "12abcde3-416c-4000-9123-000000000002";
const roleOf = (role, id) => role + "_" + id.replaceAll("-", "");
const model = { runner: "model", model: "standard", tool: "none" };
const statistics = { runner: "statistics", tool: "summary" };
const defaults = {
  ZM_RUNNER: "model",
  ZM_MODEL: "standard",
  ZM_MODEL_URL: "https://model.invalid/run",
};
const unaffected = [undefined, "general", roleOf("rd_biz", project), roleOf("rd_pm", project)];
const stages = { rd_dev: "D02", rd_qa: "D03", rd_ops: "D04" };
const routes = [
  { provider: "Codex", list: "ZM_CODEX_PROJECT_IDS", settings: {} },
  {
    provider: "97API",
    list: "ZM_ENGINEERING_PROJECT_IDS",
    settings: { ZM_ENGINEERING_PROVIDER: "97api" },
  },
];

for (const { provider, list, settings } of routes) {
  const env = { ...defaults, ...settings, [list]: project };
  for (const [prefix, step] of Object.entries(stages)) {
    const blocked = new RegExp(
      "请在智脉研发流程 " +
        step +
        " 使用独立 " +
        provider +
        " 执行端" +
        (prefix === "rd_ops" ? ".*仅.*预检.*无.*上线" : ""),
    );
    const role = roleOf(prefix, project);

    test(
      provider + " " + prefix + " cannot use inherited or explicit text and statistics runtimes",
      () => {
        for (const id of [project, other]) {
          for (const execution of [undefined, model, statistics]) {
            for (const lead of [true, false]) {
              const member = { role: roleOf(prefix, id), execution, nativeModel: "standard" };
              assert.throws(
                () =>
                  resolveExecution(member, lead, {
                    ...env,
                    [list]: project + "," + other,
                  }),
                blocked,
              );
            }
          }
        }
        for (const runner of ["statistics", "model"])
          assert.throws(
            () => resolveExecution({ role }, true, { ...env, ZM_RUNNER: runner }),
            blocked,
          );
      },
    );

    test(provider + " " + prefix + " requires an exact project role match with opt-in", () => {
      for (const key of [
        ...unaffected,
        prefix,
        prefix + "_a",
        role + "_backup",
        roleOf(prefix, other),
      ]) {
        assert.equal(resolveExecution({ role: key }, true, env).target.model, "standard");
      }
      const legacy = defaults;
      assert.equal(resolveExecution({ role }, true, legacy).target.model, "standard");
      assert.equal(
        resolveExecution({ role: roleOf(prefix, other), execution: statistics }, true, env).config
          .runner,
        "statistics",
      );
    });

    test(
      provider + " " + prefix + " blocks the team before requests, admission or billing",
      async () => {
        const calls = [];
        const task = {
          members: [
            { role: "general", name: "通用", agent: "a", execution: model },
            { role, name: prefix, agent: "b" },
          ],
          leadRole: "general",
          goal: "汇总当前研发进度。",
          notes: [],
        };
        await assert.rejects(
          executeTeam(task, {
            env,
            request: async () => calls.push("request"),
            recordUsage: async () => calls.push("usage"),
            admit: async () => calls.push("admit"),
          }),
          blocked,
        );
        assert.deepEqual(calls, []);
      },
    );
  }

  test(
    provider +
      " malformed lists fail closed only on project engineering roles and never echo configuration",
    () => {
      for (const value of [
        "",
        " ",
        "invalid",
        project.toUpperCase(),
        project.replaceAll("-", ""),
        project + ",",
        other + ",invalid",
      ]) {
        const badConfig = { ...env, [list]: value };
        for (const prefix of Object.keys(stages))
          assert.throws(
            () => resolveExecution({ role: roleOf(prefix, project) }, true, badConfig),
            (error) => error.message.includes(list) && !/invalid/.test(error.message),
          );
        for (const role of unaffected)
          assert.equal(resolveExecution({ role }, true, badConfig).target.model, "standard");
      }
    },
  );
}

test("explicit 97API projects override their legacy route without changing other Codex projects", () => {
  const hybrid = {
    ...defaults,
    ZM_CODEX_PROJECT_IDS: project + "," + other,
    ZM_ENGINEERING_PROJECT_IDS: project,
    ZM_ENGINEERING_PROVIDER: "97api",
  };
  for (const prefix of Object.keys(stages)) {
    assert.throws(
      () => resolveExecution({ role: roleOf(prefix, project) }, false, hybrid),
      /独立 97API 执行端/,
    );
    assert.throws(
      () => resolveExecution({ role: roleOf(prefix, other) }, false, hybrid),
      /独立 Codex 执行端/,
    );
  }
});

test("an incomplete engineering route cannot silently use the deployment default", () => {
  for (const value of [undefined, "", "invalid-provider"]) {
    const badConfig = {
      ...defaults,
      ZM_ENGINEERING_PROJECT_IDS: project,
      ZM_ENGINEERING_PROVIDER: value,
    };
    for (const prefix of Object.keys(stages)) {
      assert.throws(
        () => resolveExecution({ role: roleOf(prefix, project) }, true, badConfig),
        (error) =>
          error.message.includes("ZM_ENGINEERING_PROVIDER") &&
          !error.message.includes("invalid-provider"),
      );
      assert.equal(
        resolveExecution({ role: roleOf(prefix, other) }, true, badConfig).target.model,
        "standard",
      );
    }
    for (const role of unaffected)
      assert.equal(resolveExecution({ role }, true, badConfig).target.model, "standard");
  }
  const missingList = { ...defaults, ZM_ENGINEERING_PROVIDER: "97api" };
  assert.throws(
    () => resolveExecution({ role: roleOf("rd_dev", project) }, true, missingList),
    /ZM_ENGINEERING_PROJECT_IDS/,
  );
});
