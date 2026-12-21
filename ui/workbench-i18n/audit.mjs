import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseSync } from "oxc-parser";
import { isUiFile, localize, visitCopy } from "./transform.mjs";

const root = fileURLToPath(new URL("../src/", import.meta.url));
const messages = JSON.parse(readFileSync(path.join(root, "i18n/workbench/zh-CN.json")));
const missing = new Map();
const hits = new Set();
let files = 0, changed = 0, translated = 0, total = 0;
for (const name of readdirSync(root, { recursive: true }).sort()) {
  const file = name.replaceAll("\\", "/");
  if (!isUiFile(file)) continue;
  const source = readFileSync(path.join(root, file), "utf8");
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw Error(file + ": " + errors[0].message);
  files++;
  visitCopy(program, source, (key) => {
    if (!/[a-zA-Z]/.test(key)) return;
    total++;
    if (Object.hasOwn(messages, key)) {
      translated++;
      hits.add(key);
    } else {
      const entry = missing.get(key) ?? { count: 0, file };
      entry.count++;
      missing.set(key, entry);
    }
  }, file);
  const output = localize(source, program, messages, file);
  if (!output) continue;
  changed++;
  const checked = parseSync(file, output);
  if (checked.errors.length) throw Error(file + " after localization: " + checked.errors[0].message);
}
console.log(JSON.stringify({ files, changed, translated, total, matchedKeys: hits.size, unmatchedKeys: missing.size }));
if (process.argv.includes("--missing")) {
  for (const [key, { file, count }] of [...missing].sort((a, b) => b[1].count - a[1].count)) {
    console.log([count, file, JSON.stringify(key)].join("\t"));
  }
}
for (const required of ["New Task", "New task", "Tasks", "Chat", "Agents", "Approve", "Reject"]) {
  if (!hits.has(required)) throw Error("Check changed navigation or catalog: " + required);
}
