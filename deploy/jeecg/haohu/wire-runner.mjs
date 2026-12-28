// Produce the adapter for the existing Haohu process runner without changing
// its knowledge, memory or case dispatch. Refuse an unreviewed runner version.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const input = readFileSync(process.argv[2], "utf8");
const expected =
  "3527a730b44d8cc158508fba0739999b513048572a192b4222ee94d7a83b2d78";
if (createHash("sha256").update(input).digest("hex") !== expected)
  throw Error("请先核对现有执行器版本");
const beforeKnowledge = "    const { runKnowledge }";
const beforeRetry = "  const retry = reason ===";
const delivery = [
  '    if (current.description?.startsWith("【智脉商户任务 v1】\\n")) {',
  '      const { runShop } = await import("./shop-agent.mjs");',
  "      return runShop(current);",
  "    }",
  "",
].join("\n");
const resubmission = [
  '  if (["issue_disposition_repair","issue_status_changed","merchant_resubmission"].includes(reason)) {',
  "    const t = await issue(id);",
  "    if (t.companyId === companyId && t.assigneeAgentId === agentId &&",
  '        t.createdByUserId === "local-board" && !t.parentId && !t.assigneeAdapterOverrides &&',
  '        ["todo","in_progress"].includes(t.status) && t.description?.startsWith("【智脉商户任务 v1】\\n"))',
  "      return child(id);",
  "  }",
  "",
].join("\n");
process.stdout.write(
  input
    .replace(beforeKnowledge, delivery + beforeKnowledge)
    .replace(beforeRetry, resubmission + beforeRetry),
);
