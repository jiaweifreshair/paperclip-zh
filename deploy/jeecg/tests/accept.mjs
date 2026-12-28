import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const origin = process.env.ZM_ORIGIN;
assert.equal(process.env.ZM_LOCAL_TEST, "1");
assert.equal(new URL(origin).hostname, "127.0.0.1");
const ok = (label) => console.log("✓", label);
async function as(username, view = "client", expected = 200) {
  let cookie = "";
  async function call(op, body = {}, status = 200) {
    const r = await fetch(origin + "/api/" + op, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ view, ...body }),
    });
    if (r.headers.has("set-cookie"))
      cookie = r.headers.get("set-cookie").split(";")[0];
    const result = await r.json();
    assert.equal(
      r.status,
      status,
      username + " " + op + " " + (result.error || ""),
    );
    return result;
  }
  const password = readFileSync(
    process.env.ZM_FIXTURE + "/" + username + ".pw",
    "utf8",
  );
  {
    const a = await fetch(process.env.JEECG_URL + "/sys/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const login = await a.json();
    assert(login.success);
    const employee = view === "client" && expected === 200;
    const device = async (op, body = {}) =>
      fetch(origin + "/organization/device/" + op, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const pair = employee ? await (await device("start")).json() : null;
    const authorize = (path) =>
      fetch(origin + "/organization/" + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          origin: process.env.ZM_ORG_URL,
          "X-Access-Token": login.result.token,
        },
        body: JSON.stringify({
          tenant: Number(process.env.ZM_TENANT),
          code: pair?.code,
        }),
      });
    if (employee) {
      assert.equal((await authorize("session")).status, 403);
      assert.equal((await authorize("device/approve")).status, 200);
    }
    const r = employee
      ? await device("claim", { key: pair.key })
      : await authorize("session");
    assert.equal(r.status, expected);
    cookie = r.headers.get("set-cookie")?.split(";")[0] ?? "";
  }
  return call;
}
const admin = await as("director", "admin");
const worker = await as("lin");
const finance = await as("xu");
const unrelated = await as("chen");
await as("guest", "client", 401);
for (const retired of ["/api/login", "/api/captcha", "/client"]) {
  const r = await fetch(origin + retired, {
    method: retired === "/client" ? "GET" : "POST",
    headers: { origin, "content-type": "application/json" },
    body: retired === "/client" ? undefined : "{}",
  });
  assert.equal(r.status, 404);
}
assert.equal((await worker("organization-profile")).admin, false);
assert.equal((await admin("organization-profile")).admin, true);
const state = await admin("state");
assert.equal(state.people.length, 4);
assert(!(await worker("state")).people);
await worker("state", { view: "admin" }, 403);
await worker("configure", {}, 403);
assert.equal(
  (await fetch(origin + "/api/auth/sign-up/email", { method: "POST" })).status,
  404,
);
ok("JeecgBoot 登录、非本组织拒绝、普通成员无目录和管理权限、旧注册入口不可用");
const base = {
  owners: ["member1", "member2"],
  reviewers: ["member3"],
  deciders: [],
  partners: [],
  mode: "review",
};
const find = (s) => state.resources.find((x) => x.scene === s)?.rev || 0;
await admin(
  "configure",
  {
    scene: "unit_product",
    rev: find("unit_product"),
    policy: { ...base, owners: ["member5"] },
  },
  422,
);
for (const key of ["unit_product", "unit_finance"]) {
  const rev = find(key);
  await admin("configure", { scene: key, rev, policy: base });
  await admin("configure", { scene: key, rev, policy: base }, 409);
}
const group = {
  name: "销量复盘",
  mission: "核对销量并复算变化比例",
  sop: "先核对两期件数，再独立复算。",
  memberRoles: ["product", "finance"],
  leadRole: "product",
};
const prev = state.resources.find((x) => x.name === group.name);
const config = await admin("configure", {
  scene: prev?.scene,
  groupRev: prev?.groupRev,
  group,
  rev: prev?.rev || 0,
  policy: base,
});
const ws = await worker("state");
assert(ws.resources.filter((x) => x.canStart).length >= 3);
ok("一人多岗、多人共享、配置版本冲突及非本组织成员拦截");
const body = {
  ...config,
  title: "上期 80 件，本期 100 件，复算销量变化。",
  requestId: randomUUID(),
};
await unrelated("create", body, 403);
await worker("create", { ...body, selection: { reviewers: [] } }, 422);
const task = await worker("create", body);
assert.equal(task.phase, "review");
assert.equal((await worker("create", body)).id, task.id);
assert(!(await unrelated("state")).tasks.some((t) => t.id === task.id));
const note = "已经独立确认数量与增幅";
await worker("accept", { ...task, note }, 403);
await admin("accept", { ...task, note }, 403);
ok("防重派单、不可跳过复核、旁观者隔离、发起人与管理员均不可代签");
const back = await finance("return", {
  ...task,
  note: "请补充复算的计算公式与上期基数",
});
assert.equal(back.phase, "queued");
const retry = await worker("run", back);
await finance("accept", { ...retry, rev: 1, note }, 409);
const result = await finance("accept", { ...retry, note });
assert.equal(result.phase, "accepted");
const closed = (await admin("state")).tasks.find((t) => t.id === task.id);
assert(closed.memory.includes(note));
assert(closed.evidence.includes("25.0%"));
assert.equal(closed.round, 2);
ok("原生引擎退回、同单重做、拒绝过期版本、复核验收、管理端决策记忆 " + task.id);
const direct = await worker("create", {
  scene: "unit_finance",
  rev: find("unit_finance") + 1,
  title: "本期 96 件，上期 120 件，核对件数变化。",
  requestId: randomUUID(),
});
await finance("accept", { ...direct, note: "逐项核验销量变化比例无误" });
ok("单神经元直接派单和交付 " + direct.id);
await unrelated("logout");
await unrelated("state", {}, 401);
ok("退出登录后工作台失效");
// Alternative human paths use the same resources; the rules below are on the fixture only.
const fixture = "unit_ops";
let rev = (await admin("state")).resources.find((r) => r.scene === fixture).rev;
async function assign(policy) {
  const r = await admin("configure", { scene: fixture, rev, policy });
  rev = r.rev;
  return r;
}
const plain = { ...base, reviewers: [], mode: "manual" };
const small = async (config) =>
  worker("create", {
    ...config,
    title: "上期 50 件，本期 55 件，请核算变化。",
    requestId: randomUUID(),
  });
const manual = await small(await assign(plain));
assert.equal(manual.phase, "queued");
const completed = await worker("run", manual);
assert.equal(completed.phase, "decision");
await worker("accept", { ...completed, note });
const auto = await small(await assign({ ...plain, mode: "auto" }));
assert.equal(auto.phase, "closed");
assert(!(await admin("state")).tasks.find((t) => t.id === auto.id).memory);
ok("人工启动和自动交付均可运行，自动交付不生成签字记录");
const moving = await small(await assign(base));
await assign({ ...base, reviewers: ["member4"] });
await finance("accept", { ...moving, note }, 403);
assert(
  (await admin("state")).tasks.find((t) => t.id === moving.id).needsTransfer,
);
const transferred = await admin("handover", {
  ...moving,
  person: "member4",
  note: "已调整复核岗位，请新复核人接手。",
});
const backup = await as("chen");
await backup("accept", { ...transferred, note });
ok("撤权立即生效，同职责移交后可验收");
await assign({ ...plain, owners: ["member1"] });
assert(!(await worker("state")).resources.some((r) => r.scene === fixture));
const j = process.env.JEECG_URL;
assert.equal(new URL(j).hostname, "127.0.0.1");
const adminLogin = await fetch(j + "/sys/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    username: "director",
    password: readFileSync(process.env.ZM_FIXTURE + "/director.pw", "utf8"),
  }),
}).then((r) => r.json());
assert(adminLogin.success);
async function change(status) {
  const r = await fetch(j + "/sys/user/frozenBatch", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Id": "731",
      "X-Access-Token": adminLogin.result.token,
    },
    body: JSON.stringify({ ids: "member2", status }),
  });
  const data = await r.json();
  assert(data.success, "JeecgBoot 测试身份状态更新失败");
}
await change(2);
try {
  await worker("state", {}, 401);
  assert(!(await admin("state")).people.some((p) => p.id === "member2"));
  ok(
    "JeecgBoot 原生冻结后，员工已有会话下一次请求被拒，Paperclip 人员选择同步移除",
  );
} finally {
  await change(1);
}
assert((await admin("state")).people.some((p) => p.id === "member2"));
ok("测试账号已恢复启用，人员选择同步恢复");
