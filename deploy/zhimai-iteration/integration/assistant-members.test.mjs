import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { setupAssistant } from "../../../server/src/jeecg/assistant-gateway.mjs";
import { principal } from "../../../server/src/jeecg/assistant-memory.mjs";

const python = process.env.ZM_TEST_MEM0_PYTHON;
test(
  "pilot upgrade, independent personal plans and task edits across accounts and devices",
  { skip: !python },
  async (t) => {
    const pg = new PGlite();
    t.after(() => pg.close());
    await pg.exec(
      await readFile(
        new URL("../../zhimai-memory/schema.sql", import.meta.url),
        "utf8",
      ),
    );
    const sql = {
      begin: (fn) =>
        pg.transaction((tx) =>
          fn({ unsafe: async (q, args) => (await tx.query(q, args)).rows }),
        ),
    };
    const issuer = "https://login.invalid",
      tenant = 11,
      company = randomUUID();
    const count = async () =>
      (await pg.query("select owner from public.zm_personal_assistant")).rows
        .length;
    const first = randomUUID(),
      other = randomUUID();
    // Reuse exactly the v1 storage key and state shape but never a production account.
    const oldOwner = principal({
      issuer,
      tenant,
      companyId: company,
      memberId: first,
    });
    const eventId = randomUUID();
    const original = {
      revision: 1,
      events: [],
      memories: [
        {
          id: eventId,
          text: "下载中心测试要截图，备注青竹",
          createdAt: new Date().toISOString(),
        },
      ],
    };
    await pg.query(
      "insert into public.zm_personal_assistant(owner,snapshot) values ($1,$2::text::jsonb)",
      [oldOwner, JSON.stringify(original)],
    );
    const env = {
      ZM_COMPANY_ID: company,
      ZM_ASSISTANT_PYTHON: python,
      ZM_ASSISTANT_MEMBER: first,
      ZM_ASSISTANT_DISPATCH: "1",
      ZM_ASSISTANT_ACCESS: "members",
    };
    function connect(config = env, org = {}) {
      const app = setupAssistant({ issuer, tenant, sql, env: config, ...org });
      t.after(app.close);
      return async (id, name = "同名成员") => {
        const session = {
          id,
          sessionId: randomUUID(),
          scope: { company: config.ZM_COMPANY_ID },
        };
        const directory = {
          tenant: org.tenant ?? tenant,
          me: { id, name },
          admin: false,
        };
        const send = (input) =>
          app.handle({
            req: { get: () => undefined },
            session,
            directory,
            input,
          });
        const { enabled, accountKey } = await send({ action: "availability" });
        assert.equal(enabled, true);
        return (action, fields = {}) => send({ action, accountKey, ...fields });
      };
    }
    const login = connect();
    const a = await login(first),
      b = await login(other);
    assert.equal(await count(), 1); // menu probes don't create personal state
    const initial = await a("home");
    assert.deepEqual(initial.memories, original.memories);
    assert.deepEqual(initial.tasks, []);
    assert.equal(initial.canDispatch, false);
    assert.deepEqual((await b("home")).memories, []);
    await b("remember", { eventId, text: "下载中心测试先列问题，备注紫苏" });
    await a("profile", { name: "小舟", style: "concise" });
    const prompt = {
      text: "优化下载中心失败重试流程",
      sourceIds: [],
      projectId: initial.projects[0].id,
      scenario: "auto",
    };
    const [pa, pb] = await Promise.all([a("plan", prompt), b("plan", prompt)]);
    assert.equal(pa.canSave, true);
    assert.equal(pa.canDispatch, false);
    assert.equal(pa.references.length, 1);
    assert.match(pa.acceptance, /截图/);
    assert.doesNotMatch(JSON.stringify(pa), /紫苏/);
    assert.match(pb.acceptance, /先列问题/);
    assert.doesNotMatch(JSON.stringify(pb), /青竹/);
    assert.notDeepEqual(pa.steps, pb.steps);
    const save = { digest: pa.digest };
    await assert.rejects(b("saveTask", save), { status: 409 });
    await assert.rejects(a("dispatch", { ...save, confirmed: true }), {
      status: 409,
    });
    const { task } = await a("saveTask", save);
    assert.doesNotMatch(JSON.stringify(task), /青竹|references|memoryId/);
    assert.deepEqual((await a("saveTask", save)).task, task);
    assert.equal((await a("home")).tasks.length, 1);
    const edit = { id: task.id, revision: task.revision, status: "done" };
    await assert.rejects(b("setTask", edit), { status: 404 });
    assert.deepEqual((await b("home")).tasks, []);
    const desktop = await login(first, "改名后的成员");
    assert.equal((await desktop("home")).profile.name, "小舟");
    assert.notEqual((await b("home")).profile.name, "小舟");
    assert.deepEqual((await desktop("home")).tasks, [task]);
    await assert.rejects(desktop("saveTask", save), { status: 409 });
    const done = await desktop("setTask", edit);
    assert.equal(done.task.status, "done");
    await assert.rejects(a("setTask", edit), { status: 409 });
    const reopen = await a("setTask", {
      ...edit,
      status: "todo",
      revision: done.task.revision,
    });
    await desktop("removeTask", {
      id: task.id,
      revision: reopen.task.revision,
    });
    await assert.rejects(a("saveTask", save), { status: 409 });
    assert.deepEqual((await a("home")).tasks, []);
    await a("forget", { id: eventId });
    assert.deepEqual((await desktop("home")).memories, []);
    assert.equal((await b("home")).memories.length, 1);
    assert.equal(await count(), 2);
    for (const otherLogin of [
      connect({ ...env, ZM_COMPANY_ID: randomUUID() }),
      connect(env, { issuer: "https://another.invalid" }),
      connect(env, { tenant: 12 }),
    ]) {
      const otherSpace = await (await otherLogin(other))("home");
      assert.deepEqual(otherSpace.memories, []);
      assert.deepEqual(otherSpace.events, []);
    }
    assert.equal(await count(), 5);
    const after = (
      await pg.query(
        "select snapshot from public.zm_personal_assistant where owner=$1",
        [oldOwner],
      )
    ).rows[0].snapshot;
    assert.doesNotMatch(JSON.stringify(after), /青竹|紫苏|下载中心/);
  },
);
