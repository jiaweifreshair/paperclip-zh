// Compatibility entry for existing deployment scripts. Only Paperclip's organization UI is built.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

execFileSync("pnpm", ["run", "build:organization"], {
  cwd: fileURLToPath(new URL("../../ui/", import.meta.url)),
  stdio: "inherit",
});
