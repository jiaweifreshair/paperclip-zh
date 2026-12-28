import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { merchantDirectory } from "./merchants.mjs";

const merchantId = randomUUID();
const caseId = randomUUID();
const entry = { caseId, merchantId, classificationRev: 0, merchantRev: 2 };

function setup({ admin = true, owner = "ops", active = true } = {}) {
  const writes = [],
    events = [];
  const api = merchantDirectory({
    ns: "test",
    company: "shop-tenant",
    uuid: /^[0-9a-f-]{36}$/,
    auth: { admin, me: { id: "ops" }, people: [{ id: "ops" }, { id: "two" }] },
    check: (ok, message) => {
      if (!ok) throw new Error(message);
    },
    required: (x) => x.trim(),
    audit: (...args) => events.push(args),
    async q(sql, params) {
      assert.equal(params[0], "shop-tenant");
      if (sql.startsWith("SELECT created_by"))
        return [{ created_by: "ops", merchant_id: null, classification_rev: 0 }];
      if (sql.startsWith("SELECT owner_id")) return [{ owner_id: owner, active, rev: 2 }];
      if (sql.startsWith("SELECT id FROM")) return [];
      if (sql.startsWith("SELECT id,name")) {
        assert.equal(params[1], false);
        assert.equal(params[2], "ops");
        return [];
      }
      writes.push({ sql, params });
      return [{ rev: 1 }];
    },
  });
  return { api, writes, events };
}

test("employee views stay scoped to their own merchants and cannot write merchant metadata", async () => {
  const { api, writes } = setup({ admin: false });
  await api.list(true);
  await assert.rejects(api.link(entry), /管理员/);
  await assert.rejects(api.save({}), /管理员/);
  assert.equal(writes.length, 0);
});

test("invalid ownership, disabled stores and stale classifications fail before write", async () => {
  for (const cfg of [{ owner: "two" }, { active: false }]) {
    const { api, writes } = setup(cfg);
    await assert.rejects(api.link(entry));
    assert.equal(writes.length, 0);
  }
  const { api, writes } = setup();
  await assert.rejects(api.link({ ...entry, classificationRev: 1 }));
  await assert.rejects(api.link({ ...entry, merchantRev: 1 }));
  await assert.rejects(api.save({ name: "某茶社", owner: "someone-else", rev: 0, active: true }));
  assert.equal(writes.length, 0);
});

test("classification writes only the association, records an audit event, and keeps delivery intact", async () => {
  const { api, writes, events } = setup();
  await api.link(entry);
  assert.equal(writes.length, 1);
  assert.doesNotMatch(writes[0].sql, /trace|participants|phase|updated_at/);
  assert.equal(events[0][0], "merchant.linked");
  assert.equal(events[0][2].merchant, merchantId);
});

test("display spelling remains intact while the uniqueness key normalizes width", async () => {
  const { api, writes } = setup();
  await api.save({ name: "茶社（示例）", owner: "ops", rev: 0, active: true });
  assert.deepEqual(writes[0].params.slice(2, 4), ["茶社（示例）", "茶社(示例)"]);
});
