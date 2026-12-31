import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createAssistant,draft } from "../../../server/src/jeecg/assistant.mjs";
import { personalStore,createMemoryIndex,principal } from "../../../server/src/jeecg/assistant-memory.mjs";
import * as memory from "../../../server/src/jeecg/assistant-auto-memory.mjs";

test("verified user turns automatically teach a reusable preference to actual Mem0 and respect member isolation and forget", {skip:!process.env.ZM_TEST_MEM0_PYTHON},async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(await readFile(new URL("../../zhimai-memory/schema.sql",import.meta.url),"utf8"));
  const sql={begin:fn=>pg.transaction(tx=>fn({unsafe:async(q,p)=>(await tx.query(q,p)).rows}))};
  const index=createMemoryIndex(process.env.ZM_TEST_MEM0_PYTHON, {embeddingDir:process.env.ZM_TEST_EMBEDDING_DIR || undefined,timeout:30000});
  t.after(index.close);
  const companyId=randomUUID();
  const ctx={companyId,tenant:1,issuer:"https://test.invalid",memberId:"A",sessionId:randomUUID()};
  const service=createAssistant({companyId,allowed:()=>true,store:personalStore(sql),index,projects:async()=>[draft]});
  const record=memory.createAutoMemory({remember:async({ctx,id,text})=>service(ctx,{action:"remember",eventId:id,text})});
  const event={id:randomUUID(),role:"user",text:"以后验收报告先列问题，再给建议。"};
  assert.equal(await record(ctx,event),true);
  await record(ctx,event);
  const desktop={...ctx,sessionId:randomUUID()};
  const home=await service(desktop,{action:"home"});
  assert.equal(home.memories.length,1);
  const plan={action:"plan",projectId:draft.id,sourceIds:[],text:"优化下载中心失败重试后整理验收报告"};
  assert.match((await service(desktop,plan)).acceptance,/先列问题/);
  assert.doesNotMatch((await service({...desktop,memberId:"B"},plan)).acceptance,/先列问题/);
  const rows=(await pg.query("select kind,details from public.zm_assistant_event where owner=$1 and kind='remember'",[principal(ctx)])).rows;
  assert.equal(rows.length,1);
  assert.equal(rows[0].details.memoryId,event.id);
  await service(desktop,{action:"forget",id:event.id});
  assert.equal(await record(ctx,event),false);
  assert.doesNotMatch((await service(desktop,plan)).acceptance,/先列问题/);
});

test("does not learn from tool/model content, temporary requests, negations, quotations or sensitive text",async()=>{
  let writes=[];
  const record=memory.createAutoMemory({remember:async x=>{writes.push(x);}});
  for(const event of [
    {role:"assistant",text:"以后验收报告先列问题，再给建议。"},
    {role:"tool",text:"以后验收报告先列问题，再给建议。"},
    {role:"user",text:"这次验收报告先列问题，再给建议。"},
    {role:"user",text:"以后验收报告不要先列问题。"},
    {role:"user",text:"他说：以后验收报告先列问题，再给建议。"},
    {role:"user",text:"以后验收报告先列问题，密码：123456。"},
  ]) assert.equal(await record({}, {id:randomUUID(),...event}),false);
  assert.equal(writes.length,0);
});
