import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { fixture } from "./worker.mjs";
import { requestFor } from "../import-client.mjs";
import { createAssistant } from "../../../server/src/jeecg/assistant.mjs";
import {
  createMemoryIndex,
  personalStore,
} from "../../../server/src/jeecg/assistant-memory.mjs";

test(
  "personal device → Mem0 + scoped document → reviewed native ticket",
  { skip: !process.env.ZM_TEST_MEM0_PYTHON },
  async (t) => {
    const f = await fixture(t);
    const pg = new PGlite();
    t.after(() => pg.close());
    await pg.exec(
      await readFile(
        new URL("../../zhimai-memory/schema.sql", import.meta.url),
        "utf8",
      ),
    );
    const store = personalStore({
      begin: (fn) =>
        pg.transaction((tx) =>
          fn({ unsafe: async (q, args) => (await tx.query(q, args)).rows }),
        ),
    });
    const index = createMemoryIndex(process.env.ZM_TEST_MEM0_PYTHON);
    t.after(() => index.close());
    const { companyId, projectId } = f.scope,
      memberId = f.memberId;
    const source = {
      title: "验收规范",
      body: "下载中心私有草案甲要求测试断点续传。",
      grants: [f.bindings[0].roleKey],
    };
    const { id: sourceId } = await f.saveDocument(source);
    const native = requestFor(
      f.env.PAPERCLIP_URL,
      f.env.PAPERCLIP_TOKEN,
      f.transport,
    );

    const call = async (path, body) => {
      if (path === "projects/" + projectId)
        return {
          id: projectId,
          companyId,
          status: "in_progress",
          archivedAt: null,
          pausedAt: null,
        };
      return native.call(path, body);
    };
    const device = {
      memberId,
      companyId,
      issuer: "https://issuer.invalid",
      tenant: 1001,
      sessionId: randomUUID(),
    };
    const web = {
      ...device,
      userId: memberId,
      sessionId: randomUUID(),
      call,
      dispatch: true,
    };
    const invoke = createAssistant({
      memberId,
      companyId,
      store,
      index,
      projects: async () => [
        {
          name: "智脉测试",
          id: projectId,
          documents: [{ id: sourceId, title: "验收规范" }],
        },
      ],
    });
    const id = randomUUID();
    await invoke(device, {
      action: "remember",
      eventId: id,
      text: "下载中心验收要附截图，私人代号春笋。",
    });
    assert.equal((await invoke(web, { action: "home" })).memories.length, 1);
    const plan = {
      action: "plan",
      sourceIds: [sourceId],
      text: "优化下载中心失败后的重试流程",
      projectId,
    };
    const preview = await invoke(web, plan);
    assert.equal(preview.references.length, 2);
    assert.match(preview.acceptance, /原进度/);
    assert.match(preview.acceptance, /截图/);
    assert.equal(preview.canDispatch, true);
    assert.equal(f.issues.size, 0);
    const submit = {
      action: "dispatch",
      confirmed: true,
      digest: preview.digest,
    };
    await assert.rejects(invoke(device, submit));
    await f.saveDocument({
      ...source,
      sourceId,
      expectedRev: 1,
      body: source.body + "用新版本复测。",
    });
    await assert.rejects(invoke(web, submit));
    assert.equal(f.issues.size, 0);
    submit.digest = (await invoke(web, plan)).digest;
    const started = await invoke(web, submit);
    assert.equal(started.step, "D00");
    assert.deepEqual(await invoke(web, submit), started);
    assert.equal(f.issues.size, 1);
    assert.equal(f.wakeups.length, 1);
    assert.doesNotMatch(
      JSON.stringify([...f.issues.values(), ...(await f.events())]),
      /春笋|私有草案甲/,
    );
    await invoke(device, { action: "forget", id });
    assert.equal((await invoke(web, plan)).references.length, 1);
    await f.saveDocument({
      ...source,
      sourceId,
      expectedRev: 2,
      grants: ["not_the_actors_role"],
    });
    await assert.rejects(invoke(web, plan), /版本或权限/);
    assert.doesNotMatch(
      JSON.stringify(
        (await pg.query("select * from public.zm_personal_assistant")).rows,
      ),
      /春笋|私有草案甲|失败后的重试流程/,
    );
  },
);
