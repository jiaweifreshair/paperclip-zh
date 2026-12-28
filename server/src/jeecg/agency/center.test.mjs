import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { createCenter } from "./center.mjs";
function setup(reviewers = []) {
  const ledger = new DatabaseSync(":memory:");
  const people = ["admin", "ops", "review", "other"].map((id) => ({
    id,
    name: id,
  }));
  const [admin, ops, review, other] = people.map((me) => ({
    me,
    people,
    admin: me.id === "admin",
  }));
  const rule = () => ({
    version: "unit",
    rev: 1,
    policy: {
      mode: "manual",
      owners: ["ops"],
      reviewers,
      partners: [],
      deciders: [],
    },
  });
  const c = createCenter({
    ledger,
    workspace: "org",
    pc: () => assert.fail("manual submission must wait"),
    rule,
  });
  const cat = {
    resources: [
      {
        scene: "unit_live",
        name: "直播",
        active: true,
        memberRoles: ["live"],
        leadRole: "live",
      },
    ],
    neurons: [{ name: "直播", agent: randomUUID(), role: "live" }],
  };
  const save = (d, items) =>
    c.perform("merchant", d, { items, requestId: randomUUID() });
  const item = {
    owner: "ops",
    name: "甲店",
    merchant: "演练集团",
    code: "SH01",
    category: "服饰",
  };
  const id = save(admin, [item]).stores[0];
  const req = {
    store: id,
    kind: "live",
    values: [300, 50, 4],
    storeRev: 1,
    rev: 1,
    scene: "unit_live",
    period: "2026-12-27",
    due: new Date(Date.now() + 8.64e7).toISOString(),
    priority: "medium",
  };
  return { admin, ops, review, other, c, id, save, item, req, cat };
}
test("同批原子提交、按人可见、重复提交和旧版本", () => {
  const { ops, c, id, other, req, cat } = setup();
  const b = { items: [req], requestId: randomUUID() };
  for (const invalid of [
    { ...req, storeRev: 2 },
    { ...req, store: randomUUID() },
    { ...req, kind: "media", values: [1, 2, 3] },
    { ...req, goal: "把两家一起算" },
  ])
    assert.throws(() =>
      c.perform(
        "dispatch",
        ops,
        { items: [req, invalid], requestId: randomUUID() },
        cat,
      ),
    );
  assert.equal(c.view(ops).tasks.length, 0);
  const first = c.perform("dispatch", ops, b, cat);
  assert.deepEqual(c.perform("dispatch", ops, b, cat), first);
  assert.throws(() => c.perform("dispatch", other, b, cat));
  assert.throws(() =>
    c.perform("dispatch", other, { ...b, requestId: randomUUID() }, cat),
  );
  assert.equal(c.view(other).tasks.length, 0);
  assert.equal(c.view(other).stores.length, 0);
  assert.equal(c.view(ops).tasks.length, 1);
  assert.equal(c.view(ops).tasks[0].store, id);
  assert.throws(() =>
    c.perform("agency-action", other, {
      requestId: randomUUID(),
      action: "accept",
      id: first.id,
      rev: 1,
      note: "越权不应通过",
    }),
  );
});
test("商家去重、停用、旧版覆盖和部门权限", () => {
  const { save, admin, ops, c, id, item, req, cat } = setup();
  assert.throws(() => save(ops, [item]));
  assert.throws(() => save(admin, [item]));
  save(admin, [{ ...item, id, rev: 1, active: false }]);
  assert.throws(() => save(admin, [{ ...item, id, rev: 1 }]));
  assert.throws(() =>
    c.perform(
      "dispatch",
      ops,
      { requestId: randomUUID(), items: [{ ...req, storeRev: 2 }] },
      cat,
    ),
  );
  save(admin, [{ ...item, id, rev: 2, active: true }]);
  c.perform(
    "dispatch",
    ops,
    { requestId: randomUUID(), items: [{ ...req, storeRev: 3 }] },
    cat,
  );
  assert.throws(() => save(admin, [{ ...item, id, rev: 3, active: false }]));
});

test("员工目录只返回本人，复核人由组织管理员的分工决定", () => {
  const { c, ops, req, cat, other } = setup(["review"]);
  const limited = { ...ops, people: [ops.me] };
  const b = {
    items: [{ ...req, reviewers: ["other"] }],
    requestId: randomUUID(),
  };
  const { id } = c.perform("dispatch", limited, b, cat);
  assert.equal(c.view(limited).tasks[0].id, id);
  assert.equal(c.view(other).tasks.length, 0);
  assert.equal(c.view(limited).tasks[0].policy, undefined);
  assert.equal(
    c.view({ ...limited, me: { id: "review" }, people: [{ id: "review" }] })
      .tasks[0].id,
    id,
  );
});
