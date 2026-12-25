import assert from "node:assert/strict";
import { test } from "node:test";
import { syncPack, validatePack } from "./install-org-flows.mjs";

const plans = Array.from({ length: 33 }, (_, i) => ({
  scene: "example-" + i,
  name: "Example " + i,
  steps: [{ code: "B11", name: "Draft", role: "writer", roleName: "Writer", mode: "draft" }],
}));
const pack = { version: "v1", plans, roles: { writer: "Writer" } };
const connection = { url: "https://example.invalid", companyId: "example-company", token: "test" };

function fixture() {
  const identities = [];
  const definitions = new Map();
  const writes = [];
  const transport = async (url, options) => {
    assert.equal(options.redirect, "error");
    const { companyId, params } = JSON.parse(options.body);
    assert.equal(companyId, connection.companyId);
    const reply = (data) => Response.json({ data });
    const action = new URL(url).pathname.split("/").pop();
    if (action === "governance") return reply({ identities });
    if (action === "flows") return reply({ definitions: [...definitions.values()] });
    writes.push(action);
    if (action === "identity-register") {
      identities.push({ ...params, status: "active" });
      return reply(identities[0]);
    }
    assert.equal(action, "flow-install");
    assert.ok(params.plans.length <= 32);
    for (const p of params.plans) {
      definitions.set(p.scene, {
        scene: p.scene,
        name: p.name,
        enabled: true,
        stepCount: p.steps.length,
        version: params.version,
      });
    }
    return reply({ installed: params.plans.map((p) => definitions.get(p.scene)) });
  };
  return { identities, definitions, writes, transport };
}

test("split large packs, preserve existing bindings, and verify without writes", async () => {
  const db = fixture();
  await syncPack(pack, connection, true, db.transport);
  assert.equal(db.definitions.size, 33);
  assert.equal(db.writes.filter((x) => x === "identity-register").length, 1);
  db.identities[0].agentId = "existing-agent";
  await syncPack(pack, connection, true, db.transport);
  assert.equal(db.writes.filter((x) => x === "identity-register").length, 1);
  db.writes.length = 0;
  await syncPack(pack, connection, false, db.transport);
  db.definitions.get("example-0").enabled = false;
  await assert.rejects(syncPack(pack, connection, false, db.transport), /example-0/);
  assert.deepEqual(db.writes, []);
});

test("fail before writes for duplicate scenes, unknown roles, insecure origins or conflicting identities", async () => {
  assert.throws(() => validatePack({ ...pack, plans: [...plans, plans[0]] }), /scene/);
  assert.throws(() => validatePack({ ...pack, roles: {} }), /role/);
  const db = fixture();
  await assert.rejects(syncPack(pack, { ...connection, url: "http://example.invalid" }, true, db.transport), /HTTPS/);
  db.identities.push({ roleKey: "writer", displayName: "Existing", status: "active" });
  await assert.rejects(syncPack(pack, connection, true, db.transport), /writer/);
  assert.deepEqual(db.writes, []);
});
