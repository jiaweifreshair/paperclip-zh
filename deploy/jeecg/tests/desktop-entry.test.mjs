// Render the production App, organization sign-in screen and task dialog with React.
// Only Electron IPC, unrelated application modules and visual primitives are stubbed.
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
const src = new URL("../../../../Nuphos/apps/desktop/src/", import.meta.url);

async function render(policy) {
  const calls = [];
  const window = {
    api: {
      async organizationTasks(action) {
        calls.push(action);
        if (policy === "ipc-error") throw Error("IPC unavailable");
        return { state: policy };
      },
    },
  };
  const cached = Promise.resolve({
    status: "anonymous",
    accounts: [{ key: "prior-account" }],
  });
  const modules = {
    react: React,
    "react/jsx-runtime": load("react/jsx-runtime"),
    "./app/accounts": {
      takeSignInNotice: () => null,
      subscribeAddAccount: () => () => {},
      addAccountRequest: () => null,
    },
    "./app/startupAuth": {
      startupAuth: () => {
        calls.push("restore");
        return cached;
      },
    },
    "../components/CodeInput": { codeInputClasses: "input" },
    "../components/ui/button": { Button: "button" },
    "../components/Zhimai": { Zhimai: () => null },
    "../i18n": { t: (s) => s, locale: "en" },
    "lucide-react": {
      ListChecks: () => null,
      X: () => null,
      ArrowLeft: () => null,
      ArrowUpRight: () => null,
    },
    "./LoginLanguageMenu": { LoginLanguageMenu: () => null },
    "./LoginView": { LoginView: () => "personal-login" },
  };
  for (const [id, file] of [
    ["../organization/TaskPanel", "organization/TaskPanel.tsx"],
    ["../organization/TaskSignIn", "organization/TaskSignIn.tsx"],
    ["./views/SignIn", "views/SignIn.tsx"],
    ["./App", "App.tsx"],
  ]) {
    const { code } = transformSync(readFileSync(new URL(file, src), "utf8"), {
      format: "cjs",
      loader: "tsx",
      jsx: "automatic",
    });
    const module = { exports: {} };
    runInNewContext(code, { window, module, require: (n) => modules[n] ?? {} });
    modules[id] = module.exports;
  }
  const errors = [];
  const stream = await renderToReadableStream(
    React.createElement(modules["./App"].default),
    {
      onError: (error) => errors.push(error),
    },
  );
  await stream.allReady;
  const html = await new Response(stream).text();
  assert.deepEqual(errors, []);
  assert.doesNotMatch(html, /Other sign-in options|personal-login/);
  assert.deepEqual(calls, ["policy"]);
  return html;
}
test("corporate App renders only organization login before reading any previous account", async () => {
  const html = await render("jeecg");
  assert.match(html, /Team tasks with your organization account/);
  for (const field of ["username", "password", "captcha"]) assert.ok(html.includes('name="' + field + '"'));
  assert.doesNotMatch(html, /role="alert"|sign in in your browser|connection code/i);
});
test("failed, disabled and unknown policies never restore a personal desktop", async () => {
  for (const state of ["unavailable", "disabled", "ipc-error", "unexpected"]) {
    const html = await render(state);
    assert.match(html, /role="alert"/);
    assert.doesNotMatch(html, /Team tasks with your organization account/);
  }
});
