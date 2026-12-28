import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { registerDeviceLogin } from "./device-login.mjs";

const directoryOrigin = "https://org.example.test";
const tenant = 23;

function fixture() {
  const app = express();
  const person = { admin: false, me: { id: "member" }, tenant };
  const scope = { company: "org", prefix: "EX" };
  const issued = [];
  let time = 0;
  app.use(express.json());
  registerDeviceLogin(
    app,
    {
      directoryOrigin,
      tenant,
      directory: () => person,
      company: () => scope,
      finish(_req, res, _token, d, org) {
        issued.push([d.me.id, org.company]);
        return res.json({ ok: true, prefix: org.prefix });
      },
    },
    () => time,
  );
  app.use((error, _req, res, _next) => res.status(error.status ?? 500).end());
  const device = (op) => request(app).post("/organization/device/" + op);
  const start = async () => (await device("start").send({}).expect(200)).body;
  const approve = (code, org = tenant, origin = directoryOrigin) =>
    device("approve")
      .set("Origin", origin)
      .set("X-Access-Token", "fixture")
      .send({ tenant: org, code });
  const claim = (key) => device("claim").send({ key });
  return {
    device,
    start,
    approve,
    claim,
    person,
    scope,
    issued,
    advance(ms) {
      time += ms;
    },
  };
}

test("only the approved client receives a new employee session, once", async () => {
  const f = fixture();
  const a = await f.start(),
    b = await f.start();
  assert.notEqual(a.key, b.key);
  assert.match(a.code, /^[A-F0-9]{10}$/);
  await f.claim(a.key).expect(202);
  const approval = await f
    .approve(a.code.slice(0, 5) + " " + a.code.slice(5))
    .expect(200);
  assert.deepEqual(approval.body, { ok: true });
  await f.approve(a.code).expect(410);
  await f.claim(b.key).expect(202);
  const results = await Promise.all([f.claim(a.key), f.claim(a.key)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 410]);
  assert.deepEqual(results.find((r) => r.status === 200).body, {
    ok: true,
    prefix: "EX",
  });
  assert.deepEqual(f.issued, [["member", "org"]]);
});

test("expired and cancelled connections cannot be completed", async () => {
  const f = fixture();
  const a = await f.start(),
    b = await f.start();
  await f.approve(b.code).expect(200);
  await f.device("cancel").send({ key: b.key }).expect(204);
  await f.claim(b.key).expect(410);
  f.advance(a.expiresIn * 1000);
  await f.approve(a.code).expect(410);
  await f.claim(a.key).expect(410);
  assert.equal(f.issued.length, 0);
});

test("only employee approval from the configured organization is accepted", async () => {
  const f = fixture();
  const { code } = await f.start();
  await f.approve(code, tenant + 1).expect(403);
  await f.approve(code, tenant, "https://other.example.test").expect(403);
  f.person.admin = true;
  await f.approve(code).expect(403);
  assert.equal(f.issued.length, 0);
});

for (const change of ["person", "role", "company", "tenant"]) {
  test(
    "rechecks " + change + " before issuing the client session",
    async () => {
      const f = fixture();
      const { key, code } = await f.start();
      await f.approve(code).expect(200);
      if (change === "person") f.person.me.id = "another";
      if (change === "role") f.person.admin = true;
      if (change === "company") f.scope.company = "another";
      if (change === "tenant") f.person.tenant++;
      const r = await f.claim(key);
      assert.ok([403, 410].includes(r.status));
      assert.equal(f.issued.length, 0);
    },
  );
}
