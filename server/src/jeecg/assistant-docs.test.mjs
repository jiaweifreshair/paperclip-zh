import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { readDocuments } from "./assistant-docs.mjs";

const companyId = randomUUID();
const projectId = randomUUID();
const sourceId = randomUUID();
const second = randomUUID();
const grant = { companyId, projectId, sourceId };
const scope = {
  companyId,
  projectId,
  grants: [grant],
  query: "改进登录验证码提示",
};
const body = "登录验证码过期时，请提示用户刷新。";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const source = {
  id: sourceId,
  title: "登录流程",
  rev: 2,
  leaseUntilMs: Date.now() + 60_000,
  grants: ["product"],
  sourceKey: "private",
  body,
  contentHash: hash(body),
};
const read = (opts = {}) =>
  readDocuments({ ...scope, call: async () => ({ data: source }), ...opts });

test("reads only this project's approved sources through the caller's action channel", async () => {
  const calls = [];
  const grants = [
    { ...grant, projectId: randomUUID(), sourceId: randomUUID() },
    { ...grant, companyId: randomUUID(), sourceId: randomUUID() },
    grant,
    grant,
    { ...grant, sourceId: second },
  ];
  const call = async (path, params) => {
    calls.push([path, params]);
    return { data: { ...source, id: params.params.sourceId } };
  };
  const expected = (id) => ({
    id,
    title: source.title,
    rev: 2,
    contentHash: hash(body),
    text: body,
  });
  assert.deepEqual(await read({ grants, call }), [
    expected(sourceId),
    expected(second),
  ]);
  assert.deepEqual(
    calls,
    [sourceId, second].map((id) => [
      "plugins/zhimai.plugin-org/actions/source-read",
      { companyId, params: { sourceId: id } },
    ]),
  );
  calls.length = 0;
  assert.deepEqual(await read({ grants, call, sourceIds: [second] }), [
    expected(second),
  ]);
  assert.equal(calls.length, 1);
  assert.deepEqual(await read({ grants, call, sourceIds: [] }), []);
  assert.deepEqual(await read({ grants: [], call }), []);
  assert.equal(calls.length, 1);
});

test("validates every requested source and scope before the first read", async () => {
  let called = false;
  const call = async () => {
    called = true;
  };
  const many = Array.from({ length: 9 }, () => ({
    ...grant,
    sourceId: randomUUID(),
  }));
  for (const opts of [
    { companyId: "" },
    { projectId: "bad" },
    { grants: null },
    { grants: [{ ...grant, sourceId: "bad" }] },
    { sourceIds: null },
    { sourceIds: sourceId },
    { sourceIds: [sourceId, second] },
    { sourceIds: Array(1) },
    { grants: [{ ...grant, companyId: randomUUID() }], sourceIds: [sourceId] },
    { grants: [{ ...grant, projectId: randomUUID() }], sourceIds: [sourceId] },
    { grants: many },
    { query: " " },
    { query: "x".repeat(4001) },
  ])
    await assert.rejects(read({ ...opts, call }));
  assert.equal(called, false);
});

test("never returns stale, invalid or mismatched data, even if text is relevant", async () => {
  const huge = "x".repeat(262145);
  for (const data of [
    null,
    {},
    { ...source, id: second },
    { ...source, companyId: randomUUID() },
    { ...source, rev: 0 },
    { ...source, leaseUntilMs: Date.now() - 1 },
    { ...source, leaseUntilMs: undefined },
    { ...source, reviewRequired: true },
    { ...source, contentHash: hash("different") },
    { ...source, body: huge, contentHash: hash(huge) },
    { ...source, title: "a\nb" },
  ])
    await assert.rejects(read({ call: async () => ({ data }) }));
});

test("does not cache permissions, leak upstream errors or return a partial batch", async () => {
  let reads = 0;
  const call = async () => {
    if (++reads < 3) return { data: source };
    throw new Error("private upstream body: " + body);
  };
  assert.equal((await read({ call })).length, 1);
  await assert.rejects(
    read({ call, grants: [grant, { ...grant, sourceId: second }] }),
    (err) => {
      assert.doesNotMatch(err.stack, /private|验证码/);
      assert.equal(err.cause, undefined);
      return true;
    },
  );
  assert.equal(reads, 3);
});

test("selects bounded matching evidence, never a default intro or an unrelated single source", async () => {
  const sample =
    "无关段落\n" + "甲".repeat(800) + "登录验证码 LoginHint" + "乙".repeat(800);
  const call = async () => ({
    data: { ...source, body: sample, contentHash: hash(sample) },
  });
  for (const query of ["改进登录验证码", "loginhint"]) {
    const [doc] = await read({ call, query });
    assert.ok(doc.text.length <= 400);
    assert.match(doc.text, /登录验证码 LoginHint/);
    assert.doesNotMatch(doc.text, /无关/);
  }
  assert.deepEqual(await read({ call, query: "整理报销材料" }), []);
  assert.deepEqual(await read({ query: "请帮我根据文档检查退款流程" }), []);
});
