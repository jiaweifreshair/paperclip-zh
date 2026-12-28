import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSync } from "oxc-parser";
import { isUiFile, localize } from "./transform.mjs";

// The standalone workbench uses node --test. The full UI suite uses Vitest.
// Register the same assertions with the runner that discovered this file.
const { test } = process.env.VITEST ? await import("vitest") : await import("node:test");

const dict = JSON.parse(readFileSync(new URL("../src/i18n/workbench/zh-CN.json", import.meta.url)));
function transform(code, file = "components/Example.tsx") {
  const ast = parseSync(file, code);
  assert.deepEqual(ast.errors, []);
  const output = localize(code, ast.program, dict, file);
  if (output) assert.deepEqual(parseSync(file, output).errors, []);
  return output;
}

test("static labels, fallback text and UTF-16 ranges", () => {
  const result = transform('const name = "你好🌍"; const view = <button aria-label="Approve" title="Not yet translated">{busy ? "Approving..." : "Approve"}</button>;');
  assert.ok(result.includes('const name = "你好🌍"'));
  assert.ok(result.includes('aria-label={__paperclipUiText("Approve")}'));
  assert.ok(result.includes('title="Not yet translated"'));
  assert.ok(result.includes('busy ? __paperclipUiText("Approving...") : __paperclipUiText("Approve")'));
});

test("the same English words in content and API inputs are left alone", () => {
  const code = `const status = "Approved";
    const custom = { label: "Save" };
    const payload = { title: "Save", description: "Tasks" };
    const view = <div>
      <Inbox surfaceLabel="Tasks" />
      <input value="Tasks" data-id="Save" name="Approve" />
      <button onClick={() => setStatus("Approve")}>{task.title}</button>
      <span>{message === "Tasks" ? user.name : message}</span>
      <code>Save</code><pre>Tasks</pre><textarea>Approve</textarea>
      <p translate="no">Approve</p><p contentEditable>Tasks</p>
      <a href="/Tasks">{format("Tasks")}</a>
    </div>;`;
  assert.equal(transform(code), null);
});

test("preserve task view identifiers and ignore fixtures", () => {
  const result = transform('const item = { key: "mine", label: "Mine", surface: "inbox", hint: "Assigned to you or waiting on you" };', "lib/task-views.ts");
  assert.ok(result.includes('label: __paperclipUiText("Mine")'));
  assert.ok(result.includes('key: "mine"'));
  assert.ok(result.includes('surface: "inbox"'));
  for (const file of ["components/App.test.tsx", "pages/Example.stories.tsx", "api/messages.ts", "i18n/LanguagePicker.tsx", "components/fixtures/Story.tsx"]) {
    assert.equal(isUiFile(file), false);
  }
});

test("do not replace ids, element names or user labels in navigation", () => {
  const result = transform('const view = <><Nav label="Tasks" to="/issues" /><Nav label={project.name} /><button id="Save">Save</button></>;');
  assert.ok(result.includes('label={__paperclipUiText("Tasks")} to="/issues"'));
  assert.ok(result.includes('label={project.name}'));
  assert.ok(result.includes('<button id="Save">{__paperclipUiText("Save")}</button>'));
});

test("the catalog contains nonempty plain text for the main actions", () => {
  for (const [key, value] of Object.entries(dict)) {
    assert.ok(key.trim() === key && value.trim().length > 0);
    assert.doesNotMatch(value, /<\/?[a-zA-Z]/);
  }
  for (const key of ["New task", "Chats", "Agents", "Task status", "Approve", "Reject", "Language", "My work"]) {
    assert.match(dict[key], /[\u4e00-\u9fff]/);
  }
});
