import path from "node:path";
import { parseSync } from "oxc-parser";
import { isUiFile, localize } from "./transform.mjs";

export function workbenchI18n(root, messages) {
  const prefix = path.resolve(root, "src").replaceAll("\\", "/") + "/";
  return {
    name: "paperclip:workbench-i18n",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0].replaceAll("\\", "/");
      if (!file.startsWith(prefix) || !isUiFile(file.slice(prefix.length)) || id.includes("?raw")) return null;
      const { program, errors } = parseSync(file, code);
      if (errors.length) this.error("Cannot parse " + file + ": " + errors[0].message);
      const result = localize(code, program, messages, file.slice(prefix.length));
      return result === null ? null : { code: result, map: null };
    },
  };
}
