import { randomUUID } from "node:crypto";
import { check } from "../services/collaboration/errors.mjs";
import { fingerprint, principal } from "./assistant-memory.mjs";
import { appendEvents } from "./assistant-event-journal.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const key = /^[a-zA-Z0-9._-]{1,80}$/;

// Narrow first lane: a reviewed personal plan. The trusted catalog is supplied
// by the server, never from the prompt; tools with more consequential effects
// require their own parameter validation / authorization / readback contracts.
export function createAssistantMcpExecutor({ sql, client, catalog, authorize, checkReceipt, now = Date.now }) {
  function select(intent) {
    const matches = catalog.filter(s => s.intent === intent);
    check(matches.length === 1, "当前任务没有唯一可用技能。", 403);
    const skill = matches[0];
    check(key.test(skill.id) && key.test(skill.version) && key.test(skill.tool));
    return skill;
  }
  const view = row => ({
    status: row.status, skillId: row.skill_id, skillVersion: row.skill_version,
    tool: row.tool, receipt: row.receipt ?? null,
  });
  return async ({ ctx, runId, intent, args }) => {
    const owner = principal(ctx);
    check(uuid.test(runId), "无效执行编号。", 422);
    const skill = select(intent);
    check(await authorize({ ctx, skill }), "当前账号无权使用该技能。", 403);
    // Before any MCP call: no actor, approval, endpoint or extra parameters.
    check(intent === "personal.save" && skill.tool === "save_personal_task" && args &&
      Object.keys(args).length === 1 && typeof args.digest === "string" &&
      /^[a-f0-9]{64}$/.test(args.digest), "该工具尚未开放或参数无效。", 422);
    const requestHash = fingerprint([runId, intent, skill.id, skill.version, skill.tool, args.digest]);
    const event = (kind, receipt) => ({
      eventId: randomUUID(), kind, createdAt: new Date(now()).toISOString(),
      runId, skillId: skill.id, skillVersion: skill.version, tool: skill.tool,
      ...(receipt ? {taskId:receipt.taskId} : {}),
    });
    const claim = await sql.begin(async tx => {
      await tx.unsafe("insert into public.zm_personal_assistant(owner) values ($1) on conflict do nothing",[owner]);
      const [created] = await tx.unsafe(
        "insert into public.zm_assistant_execution(owner,run_id,request_hash,skill_id,skill_version,tool,status) values ($1,$2,$3,$4,$5,$6,'started') on conflict(owner,run_id) do nothing returning *",
        [owner,runId,requestHash,skill.id,skill.version,skill.tool]);
      if (created) {
        await appendEvents(tx,owner,[event("skill.selected"),event("tool.started")]);
        return {created:true,row:created};
      }
      const [row] = await tx.unsafe("select * from public.zm_assistant_execution where owner=$1 and run_id=$2",[owner,runId]);
      check(row?.request_hash === requestHash,"执行编号不能用于另一项操作。",409);
      return {created:false,row};
    });
    // A previous started/uncertain attempt may already have changed the real
    // system. Reconciliation must be explicit; never blindly call it again.
    if (!claim.created) return view(claim.row);

    let status="uncertain", receipt=null;
    try {
      if (await authorize({ctx,skill})) {
        const {tools} = await client.listTools();
        if (tools.some(t => t.name === skill.tool)) {
          const result = await client.callTool({name:skill.tool,arguments:args},undefined,{timeout:15000});
          if (!result.isError) {
            const actual = await checkReceipt({ctx,skill,result});
            if (actual && uuid.test(actual.taskId) && ["todo","done"].includes(actual.status)) {
              receipt={taskId:actual.taskId,status:actual.status};
              status="verified";
            }
          }
        } else status="failed"; // No tool invocation was made.
      } else status="failed"; // Authorization revoked before invoking.
    } catch { /* transport/readback may fail after a write: uncertain, not completed */ }

    return sql.begin(async tx => {
      const [row] = await tx.unsafe(
        "update public.zm_assistant_execution set status=$3,receipt=$4::text::jsonb,updated_at=now() where owner=$1 and run_id=$2 and status='started' returning *",
        [owner,runId,status,JSON.stringify(receipt)]);
      check(row, "无法核验执行状态。",409);
      await appendEvents(tx,owner,[event("tool."+status,receipt)]);
      return view(row);
    });
  };
}
