import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const db = new URL("../../../packages/db/package.json", import.meta.url);
const postgres = createRequire(db)("postgres");
const url = new URL(process.env.DATABASE_URL);
assert.equal(process.env.ZM_LOCAL_TEST, "1");
assert.equal(url.hostname, "127.0.0.1");
assert.match(url.pathname, /^\/zhimai_(?:flows|web_e2e_\d+)$/);
const folder = process.argv[2];
const log = JSON.parse(readFileSync(folder + "/events.json", "utf8"));
const created = log.find((e) => e.op === "create" && e.status === 200);
assert.ok(created);
const audit = log.filter((e) => e.id === created.id);
assert.deepEqual(
  audit.map((e) => e.op),
  ["create", "return", "run", "review", "accept"],
);
assert.deepEqual(
  audit.map((e) => e.rev),
  [1, 2, 3, 4, 5],
);
const sql = postgres(url.href, { max: 1 });
try {
  const [row] = await sql`
   SELECT c.issue_prefix AS workspace, r.case_id AS task, r.phase, r.round, r.rev,
       f.name AS team, f.state AS flow_state, f.delivery->>'decision' AS delivery,
       m.status AS memory_status, m.id AS memory_id, m.summary AS summary, m.rationale AS evidence, r.trace
   FROM plugin_zhimai_org_52870edbee.collaboration_routes r
   JOIN plugin_zhimai_org_52870edbee.flow_cases f ON r.case_id=f.id AND r.company_id=f.company_id
   JOIN public.companies c ON c.id=r.company_id
   JOIN plugin_zhimai_org_52870edbee.decision_memories m ON m.case_id=r.case_id AND m.company_id=r.company_id
   WHERE r.case_id=${created.id} AND c.issue_prefix='CMP' AND m.status='active'`;
  assert.equal(row.phase, "accepted");
  assert.equal(row.delivery, "accept");
  assert.equal(row.round, 2);
  assert.equal(row.rev, 5);
  assert.equal(row.trace.filter((e) => e.runner === "statistics").length, 6);
  assert.ok(row.summary.includes("同意将本次分析归档"));
  assert.ok(row.evidence.includes("25.0%"));
  row.trace = row.trace.map(({ label, actor, round, runner }) => ({
    label,
    actor,
    round,
    runner,
  }));
  const report = {
    environment: "本机隔离测试，人员与业务数字均为虚构",
    ...row,
    actions: audit,
  };
  writeFileSync(folder + "/验收回读.json", JSON.stringify(report, null, 2));
  console.log(
    row.workspace,
    row.team,
    row.task,
    row.phase,
    row.memory_status,
    row.trace.length,
  );
} finally {
  await sql.end();
}
