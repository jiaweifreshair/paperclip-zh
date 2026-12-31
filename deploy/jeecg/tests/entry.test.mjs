// Exercise the actual script from the Vue header with local component and transport doubles.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { registerOrganizationLogin } from "../../../server/src/jeecg/organization-login.mjs";

const { transformSync } = createRequire(
  new URL("../../../../ontology-studio/package.json", import.meta.url),
)("esbuild");
const template = readFileSync(
  new URL("../PaperclipEntry.vue", import.meta.url),
  "utf8",
);
const script = template.match(
  /<script setup lang="ts">([\s\S]*?)<\/script>/,
)[1];
const login = "https://login.example.org",
  board = "https://org.example.org",
  studio = "https://ontology.example.org";
const sites = {
  VITE_ZHIMAI_BOARD_ORIGIN: board,
  VITE_ZHIMAI_STUDIO_ORIGIN: studio,
};
const read = (role) =>
  JSON.parse(
    readFileSync(join(process.env.JEECG_TEST_FIXTURES, role + ".json"), "utf8"),
  );

function startBoardEntry(app = "paperclip") {
  const portal = readFileSync(new URL("../paperclip.html", import.meta.url), "utf8");
  const values = new Map();
  const sessionStorage = {
    setItem: (k, v) => values.set(k, String(v)),
    getItem: (k) => values.get(k) ?? null,
    removeItem: (k) => values.delete(k),
  };
  let next;
  runInNewContext(portal.match(/<script>([\s\S]+?)<\/script>/)[1], {
    sessionStorage, location: { pathname: "/" + app + ".html", replace: (url) => { next = url; } },
  });
  assert.equal(next, "/dashboard/analysis?entry=" + app);
  assert.equal(values.size, 1);
  return { sessionStorage, values, search: "?entry=" + app };
}

async function setup(name, intent = {}) {
  const user = { getTenant: 71, getToken: "test-" + name };
  const locations = [],
    calls = [],
    errors = [],
    successes = [];
  const routes = new Map(),
    mount = routes.set.bind(routes);
  const company = () => ({ company: "company", prefix: "ZM" });
  registerOrganizationLogin(
    { all: mount, post: mount },
    {
      directoryOrigin: login,
      issuer: "http://127.0.0.1:18080/jeecg-boot",
      tenant: 71,
      local: false,
      company,
      bind: company,
      request: async () => Response.json(read(name)),
    },
  );
  let ready;
  const modules = {
    vue: {
      ref: (value) => ({ value }),
      computed: (fn) => ({
        get value() {
          return fn();
        },
      }),
      watch: (_read, fn) => {
        ready = fn([], [], () => {});
      },
    },
    "ant-design-vue": {
      message: { error: (e) => errors.push(e), success: (message) => successes.push(message) },
    },
    "/@/store/modules/locale": { useLocaleStore: () => ({ getLocale: "en" }) },
    "/@/store/modules/user": { useUserStore: () => user },
    "/@/utils/http/axios": {
      defHttp: {
        get: async ({ url }) => {
          assert.equal(url, "/zhimai/directory");
          return read(name).result;
        },
      },
    },
  };
  const world = {
    require: (n) => modules[n],
    URL,
    AbortSignal,
    location: { origin: login, search: intent.search || "" },
    URLSearchParams,
    sessionStorage: intent.sessionStorage,
    window: { location: { assign: (u) => locations.push(u), replace: (u) => locations.push(u) } },
  };
  world.fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith(studio)) return Response.json({ ok: true });
    const req = {
      headers: {},
      method: init.method,
      body: JSON.parse(init.body),
      get: (k) => (k === "Origin" ? login : init.headers[k]),
      is: (m) => m === init.headers["Content-Type"],
    };
    let result;
    await routes.get(new URL(url).pathname)(
      req,
      {
        set() {},
        cookie() {},
        json: (v) => {
          result = Response.json(v);
        },
      },
      (e) => {
        throw e;
      },
    );
    return result;
  };
  const { code } = transformSync(
    script +
      "\nglobalThis.entry={administrator,employee,openBoard,openStudio,code,approve,connecting}",
    {
      loader: "ts",
      format: "cjs",
      define: { "import.meta.env": JSON.stringify(sites) },
    },
  );
  runInNewContext(code, world);
  await ready;
  return { ui: world.entry, user, locations, calls, errors, successes, world, routes };
}
test("only a fresh Paperclip entry returns to the board once", async () => {
  const intent = startBoardEntry();
  const first = await setup("board", intent);
  assert.deepEqual(first.locations, [board + "/ZM/dashboard"]);
  assert.equal(first.calls.length, 1);
  assert.equal(first.calls[0].url, board + "/organization/session");
  assert.equal(intent.values.size, 0);
  assert.deepEqual((await setup("board", intent)).calls, []);
  const expired = startBoardEntry();
  for (const key of expired.values.keys()) expired.values.set(key, String(Date.now() - 610000));
  assert.deepEqual((await setup("board", expired)).calls, []);
  assert.equal(expired.values.size, 0);
});
test("a non-admin cannot exchange the board entry or pass it on", async () => {
  const intent = startBoardEntry();
  const staff = await setup("staff", intent);
  assert.deepEqual(staff.locations, []);
  assert.deepEqual(staff.calls, []);
  assert.equal(staff.errors.length, 1);
  assert.equal(intent.values.size, 0);
  assert.deepEqual((await setup("board", intent)).calls, []);
});
test("the Paperclip and Nuphos forms post only to the active application", () => {
  const read = name => readFileSync(new URL("../../../server/src/jeecg/" + name, import.meta.url), "utf8");
  const html = read("board-entry.html");
  assert.match(html, /<form method="post">/);
  for (const field of ["username", "password", "captcha"]) assert.ok(html.includes('name="' + field + '"'));
  const icon = '<link rel="icon" type="image/png" href="/favicon-32x32.png">';
  assert.ok(html.includes(icon));
  assert.match(html, /<header>\s*<img [^>]*src="\/favicon-32x32\.png"/);
  assert.doesNotMatch(html.replace(icon, ""), /JeecgBoot|统一登录|href=|<small/i);
  assert.doesNotMatch(read("sign-in.mjs"), /https?:|localStorage|sessionStorage|X-Access-Token/);
});
test("collaboration button opens the authorized board without a credential in the URL", async () => {
  const { ui, locations, calls, errors } = await setup("board");
  assert.equal(ui.administrator.value, true);
  await ui.openBoard();
  assert.deepEqual(errors, []);
  assert.deepEqual(locations, [board + "/ZM/dashboard"]);
  assert.equal(calls[0].url, board + "/organization/session");
  assert.equal(calls[0].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[0].init.body), { tenant: 71 });
});
test("the employee button and confirmation dialog use the same Velaris label", () => {
  const controls = template.split("<script setup")[0];
  assert.match(controls, /@click="showDevice"[^>]*>.*连接 Velaris.*Connect Velaris/);
  assert.match(controls, /:title="tr\('连接 Velaris', 'Connect Velaris'\)"/);
  assert.doesNotMatch(controls, /JeecgBoot|Nuphos/);
});
test("employee confirmation can be claimed through the same device endpoint", async () => {
  const { ui, locations, errors, successes, calls, routes } = await setup("staff");
  assert.equal(ui.administrator.value, false);
  assert.equal(ui.employee.value, read("staff").result.me.name);
  async function device(operation, body = {}) {
    let data;
    await routes.get("/organization/device/:operation")(
      {
        headers: {},
        params: { operation },
        body,
        is: () => true,
        get: () => undefined,
      },
      {
        cookie() {},
        json: (v) => {
          data = v;
        },
      },
      (e) => {
        throw e;
      },
    );
    return data;
  }
  const pending = await device("start");
  ui.code.value = pending.code;
  await ui.approve();
  assert.deepEqual(errors, []);
  assert.equal(successes.length, 1);
  assert.match(successes[0], /Velaris/);
  assert.deepEqual(locations, []);
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal((await device("claim", { key: pending.key })).prefix, "ZM");
});
test("studio entry targets only the configured service and cancels stale navigation", async () => {
  const { ui, user, locations, calls, world, errors } = await setup("staff");
  await ui.openStudio();
  assert.equal(calls[0].url, studio + "/organization/session");
  assert.equal(calls[0].init.headers["X-Access-Token"], user.getToken);
  assert.equal(calls[0].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[0].init.body), { tenant: 71 });
  assert.deepEqual(locations, [studio + "/?org-entry=1"]);
  world.fetch = async () => {
    user.getTenant = 72;
    return Response.json({ ok: true });
  };
  await ui.openStudio();
  assert.equal(errors.length, 1);
  assert.equal(locations.length, 1);
});

test("a direct portal visit never launches a pending application", async () => {
  const intent = startBoardEntry();
  const opened = await setup("board", { ...intent, search: "" });
  assert.deepEqual(opened.calls, []);
  assert.equal(intent.values.size, 0);
});
test("Studio entry is exclusive, same-tab and expires after one attempt", async () => {
  const intent = startBoardEntry("studio");
  const opened = await setup("staff", intent);
  assert.deepEqual(opened.locations, [studio + "/?org-entry=1"]);
  assert.equal(opened.calls.length, 1);
  assert.equal(opened.calls[0].url, studio + "/organization/session");
  assert.deepEqual((await setup("staff", intent)).calls, []);
  const crossed = startBoardEntry("studio");
  assert.deepEqual((await setup("board", { ...crossed, search: "?entry=paperclip" })).calls, []);
});
test("Nuphos requests explicit confirmation even for a board administrator", async () => {
  for (const name of ["staff", "board"]) {
    const intent = startBoardEntry("nuphos");
    const opened = await setup(name, intent);
    assert.equal(opened.ui.connecting.value, true);
    assert.deepEqual(opened.calls, []);
    assert.deepEqual(opened.locations, []);
  }
});

test("the native management tabs read only the current effective membership", async () => {
  const source = readFileSync(new URL("../tenant-name.ts", import.meta.url), "utf8");
  const { code } = transformSync(source, { loader: "ts", format: "cjs" });
  let tenant = "71";
  let calls = 0;
  const module = { exports: {} };
  runInNewContext(code, {
    module, getTenantId: () => tenant,
    getUserTenants: async () => {
      calls++;
      return { list: [{ id: 4, name: "Other" }, { id: 71, name: "Company" }] };
    },
  });
  const readName = module.exports.getLoginTenantName;
  assert.equal(await readName(), "Company");
  const pending = readName();
  tenant = "4";
  assert.equal(await pending, "");
  tenant = "345";
  assert.equal(await readName(), "");
  tenant = "";
  assert.equal(await readName(), "");
  assert.equal(calls, 3);
});
