// node ui/src/features/collaboration/build-assistant-widget.mjs <output-directory>
import { build } from "vite";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const dir = process.argv[2];
if (!dir) throw Error("Pass a directory for the optional standalone widget");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const result = await build({
  root, mode: "organization", configFile: false, envDir: false, publicDir: false,
  resolve: { alias: { "@": resolve(root, "src") } },
  define: { "process.env.NODE_ENV": '"production"' },
  oxc: { jsx: { runtime: "automatic" } },
  build: {
    write: false, minify: true,
    lib: { entry: fileURLToPath(new URL("./assistant-widget.js", import.meta.url)), formats: ["iife"], name: "ZhimaiAssistant" },
  },
});
const output = [result].flat().flatMap((bundle) => bundle.output);
const [entry] = output;
if (output.length !== 1 || entry.type !== "chunk" || entry.imports.length || entry.dynamicImports.length)
  throw Error("Widget must be a single self-contained JS file");
await mkdir(dir, { recursive: true });
await writeFile(resolve(dir, "assistant-v1.js"), entry.code);
console.log("assistant-v1.js", Buffer.byteLength(entry.code), "bytes");
