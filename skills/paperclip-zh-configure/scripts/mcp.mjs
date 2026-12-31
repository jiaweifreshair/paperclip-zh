import { existsSync } from "node:fs";
const portable = new URL(
  "../assets/deploy/zhimai-iteration/mcp.mjs",
  import.meta.url,
);
const modulePath = existsSync(portable)
  ? portable
  : new URL("../../../deploy/zhimai-iteration/mcp.mjs", import.meta.url);
const { start } = await import(modulePath);
const args = process.argv.slice(2);
if (
  args.length > 1 ||
  (args.length === 1 &&
    !["--codex-only", "--engineering-only"].includes(args[0]))
)
  throw Error("Unknown MCP mode");
if (!args.length) process.env.PAPERCLIP_ENGINEERING_PROVIDER ??= "97api";
await start({
  codexOnly: args[0] === "--codex-only",
  engineeringOnly: args[0] === "--engineering-only",
});
