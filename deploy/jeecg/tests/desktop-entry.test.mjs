// Render the native desktop App and both LoginView branches, including the
// launch policy and preload. No Electron process, saved account or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

const load = createRequire(
  new URL("../../../../ontology-studio/package.json", import.meta.url),
);
const { transformSync } = load("esbuild");
const React = load("react");
const { renderToReadableStream } = load("react-dom/server");
const desktop = new URL("../../../../Nuphos/apps/desktop/", import.meta.url);
const local = "http://127.0.0.1:47836";
const cloud = "https://nuphos-api.humguard.com";

async function render(env, expectedMode) {
  const window = {};
  const calls = [];
  const cached = Promise.resolve({
    status: "anonymous",
    accounts: [{ key: "prior-account" }],
  });
  const modules = {
    react: {
      ...React,
      // Electron is client-only. Use the store snapshot during server rendering.
      useSyncExternalStore: (subscribe, read) =>
        React.useSyncExternalStore(subscribe, read, read),
    },
    "react/jsx-runtime": load("react/jsx-runtime"),
    "./app/accounts": {
      takeSignInNotice: () => null,
      subscribeAddAccount: () => () => {},
      addAccountRequest: () => null,
    },
    "./app/startupAuth": { startupAuth: () => cached },
    "../components/CodeInput": { CodeInput: () => null, codeInputClasses: "input" },
    "../components/ui/button": { Button: "button" },
    "../i18n": { t: (s) => s, locale: "zh-CN" },
    "motion/react": { useReducedMotion: () => true },
    "./LoginLanguageMenu": { LoginLanguageMenu: () => null },
    "./LoginAccounts": { LoginAccounts: ({ accounts }) => accounts[0]?.key },
    "./LoginSocialButtons": { LoginSocialButtons: () => "personal-providers" },
    "./LoginApiEndpoint": { LoginApiEndpoint: () => "endpoint-selector" },
  };
  function compile(file) {
    const { code } = transformSync(readFileSync(new URL(file, desktop), "utf8"), {
      format: "cjs",
      loader: "tsx",
      jsx: "automatic",
    });
    const module = { exports: {} };
    runInNewContext(code, {
      window, module, process: { env }, require: (n) => modules[n] ?? {},
    });
    return module.exports;
  }
  const { policy } = compile("electron/auth/jeecg.ts");
  assert.equal(policy, expectedMode);
  modules.electron = {
    ipcRenderer: {
      sendSync(channel) {
        calls.push(channel);
        return policy;
      },
      invoke(channel) {
        throw Error("Unexpected IPC during first render: " + channel);
      },
    },
  };
  window.api = compile("electron/preload-parts/api-sign-in-sessions.ts").signInSessionsApi;
  assert.deepEqual(calls, ["auth:organizationMode"]);
  assert.equal(window.api.organizationMode, expectedMode);
  for (const [id, file] of [
    ["../components/Zhimai", "components/Zhimai.tsx"],
    ["../hooks/useErrorShake", "hooks/useErrorShake.ts"],
    ["../hooks/useStableCallback", "hooks/useStableCallback.ts"],
    ["../hooks/useTextSwap", "hooks/useTextSwap.ts"],
    ["../lib/codeEntry", "lib/codeEntry.ts"],
    ["./OrganizationLogin", "views/OrganizationLogin.tsx"],
    ["./views/LoginView", "views/LoginView.tsx"],
    ["./App", "App.tsx"],
  ]) {
    modules[id] = compile("src/" + file);
  }
  const errors = [];
  const stream = await renderToReadableStream(
    React.createElement(modules["./App"].default),
    { onError: (error) => errors.push(error) },
  );
  await stream.allReady;
  const html = await new Response(stream).text();
  assert.deepEqual(errors, []);
  return html;
}

const personal = /prior-account|personal-providers|endpoint-selector|type="email"/;
test("both native organization editions show Jeecg login without any personal options", async () => {
  for (const api of [local, cloud]) {
    const html = await render({ ZHIMAI_JEECG_API: api, NUPHOS_API_URL: api }, "jeecg");
    assert.match(html, /使用组织账号登录智脉/);
    assert.match(html, /autoComplete="username"/i);
    assert.match(html, /type="password"/);
    assert.match(html, /id="organization-answer"/);
    assert.match(html, /刷新验证码/);
    assert.doesNotMatch(html, personal);
    assert.doesNotMatch(html, /role="alert"|配置无效/);
  }
});

test("invalid or mismatched organization endpoints never fall back to personal sign-in", async () => {
  for (const env of [
    { ZHIMAI_JEECG_API: "" },
    { ZHIMAI_JEECG_API: cloud },
    { ZHIMAI_JEECG_API: local, NUPHOS_API_URL: cloud },
    { ZHIMAI_JEECG_API: "https://other.example.org", NUPHOS_API_URL: "https://other.example.org" },
  ]) {
    const html = await render(env, "invalid");
    assert.match(html, /组织服务地址配置无效/);
    assert.doesNotMatch(html, personal);
    assert.doesNotMatch(html, /<form|<input|刷新验证码/);
  }
});

test("personal desktop keeps account selection, providers and email sign-in", async () => {
  const html = await render({}, "personal");
  for (const marker of ["prior-account", "personal-providers", "endpoint-selector", 'type="email"']) {
    assert.ok(html.includes(marker), marker);
  }
  assert.doesNotMatch(html, /组织账号|配置无效|organization-answer|刷新验证码/);
});
