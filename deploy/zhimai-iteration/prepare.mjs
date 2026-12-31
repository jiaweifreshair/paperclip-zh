import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileProject } from "./workflow.mjs";

const [input, directory, ...rest] = process.argv.slice(2);
if (!input || !directory || rest.length)
  throw new Error(
    "Usage: node deploy/zhimai-iteration/prepare.mjs project.json new-output-directory",
  );
const { pack, roles, bindings, routine, scan } = compileProject(
  JSON.parse(readFileSync(input, "utf8")),
);
mkdirSync(directory, { mode: 0o700 });
for (const [name, value] of Object.entries({
  pack,
  roles,
  bindings,
  routine,
  scan,
})) {
  writeFileSync(
    join(directory, name + ".json"),
    JSON.stringify(value, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
}
console.log("本地生成一套项目配置，未连接服务器。");
