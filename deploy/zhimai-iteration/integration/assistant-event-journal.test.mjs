import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createAssistant, draft } from "../../../server/src/jeecg/assistant.mjs";
import { personalStore, principal } from "../../../server/src/jeecg/assistant-memory.mjs";

async function fixture(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(await readFile(new URL("../../zhimai-memory/schema.sql", import.meta.url), "utf8"));
  const sql = {begin: fn => pg.transaction(tx => fn({unsafe: async (q,p) => (await tx.query(q,p)).rows}))};
  const store = personalStore(sql);
  const companyId = randomUUID();
  const ctx = (memberId, tenant=1) => ({issuer: "https://test.invalid", companyId, memberId, tenant, sessionId: randomUUID()});
  const run = createAssistant({companyId, allowed: () => true, store, projects: async () => [draft], index:{search:async (_,m)=>m}});
  const events = async context => (await pg.query("select kind, details from public.zm_assistant_event where owner=$1 order by seq",[principal(context)])).rows;
  return {pg, store, ctx,run,events};
}

test("actual personal action journal survives the recent snapshot cap and omits user text", async t => {
  const {ctx,run,events} = await fixture(t);
  const a=ctx("A"), b=ctx("B"), otherTenant=ctx("A",2);
  for (let i=0;i<102;i++) await run(a,{action:"profile", name:"测试"+i, style:"standard"});
  const id=randomUUID(), text="私有记忆甲：验收先列问题";
  await run(a,{action:"remember", eventId:id,text});
  await run(a,{action:"remember",eventId:id,text}); // replay must not add event
  await run(a,{action:"forget",id});
  const rows=await events(a);
  assert.equal(rows.length,104);
  assert.equal(rows.filter(r=>r.kind==="remember").length,1);
  assert.equal(rows.filter(r=>r.kind==="forget").length,1);
  assert.doesNotMatch(JSON.stringify(rows),/私有记忆甲|测试0|验收先列问题/);
  assert.equal((await run(a,{action:"home"})).events.length,12);
  assert.deepEqual(await events(b),[]);
  assert.deepEqual(await events(otherTenant),[]);
  assert.deepEqual((await run({...a,sessionId:randomUUID()},{action:"home"})).memories,[]);
  for (let i=0;i<101;i++) await run(a,{action:"profile", name:"后续"+i, style:"standard"});
  await assert.rejects(run(a,{action:"remember",eventId:id,text}),{status:409});
});

test("personal plan, saving and edit produce different event evidence, never claim execution done", async t=>{
  const {ctx,run,events}=await fixture(t);
  const a=ctx("A");
  const plan=await run(a,{action:"plan", projectId:draft.id, sourceIds:[],text:"整理虚构报告测试"});
  const {task}=await run(a,{action:"saveTask",digest:plan.digest});
  await run(a,{action:"saveTask",digest:plan.digest});
  await run(a,{action:"setTask",id:task.id,revision:1,status:"done"});
  const rows=await events(a);
  assert.deepEqual(rows.map(r=>r.kind),["plan","saveTask","setTask"]);
  const saved=rows.find(r=>r.kind==="saveTask");
  const edited=rows.find(r=>r.kind==="setTask");
  assert.equal(saved.details.taskId,task.id);
  assert.equal(edited.details.taskId,task.id);
  assert.equal(edited.details.status,"done");
  assert.equal(edited.details.revision,2);
  assert.doesNotMatch(JSON.stringify(rows),/整理虚构报告/);
  assert.ok(!rows.some(r=>r.kind==="execution.completed"));
});

test("failed transactional journal insert cannot commit a mutated personal snapshot",async t=>{
  const {ctx,run,events,pg}=await fixture(t);
  const a=ctx("A");
  const before = await run(a,{action:"home"});
  assert.equal(before.profile.name, "星鳐");
  await pg.exec("alter table public.zm_assistant_event add constraint reject_test_event check (kind <> 'profile')");
  await assert.rejects(run(a,{action:"profile",name:"不应保存",style:"standard"}));
  assert.equal((await run(a,{action:"home"})).profile.name,before.profile.name);
  assert.deepEqual(await events(a),[]);
});
