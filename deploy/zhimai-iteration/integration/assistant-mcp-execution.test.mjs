import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createAssistant, draft } from "../../../server/src/jeecg/assistant.mjs";
import { personalStore, principal } from "../../../server/src/jeecg/assistant-memory.mjs";
import * as runtime from "../../../server/src/jeecg/assistant-mcp-execution.mjs";

async function fixture(t) {
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(await readFile(new URL("../../zhimai-memory/schema.sql",import.meta.url),"utf8"));
  const sql={begin:fn=>pg.transaction(tx=>fn({unsafe:async(q,args)=>(await tx.query(q,args)).rows}))};
  const companyId=randomUUID();
  const ctx={companyId, memberId:"A", tenant:1, issuer:"https://test.invalid", sessionId:randomUUID()};
  const app=createAssistant({companyId,allowed:()=>true,store:personalStore(sql),projects:async()=>[draft],index:{search:async(_,m)=>m}});
  const run=(input)=>app(ctx,input);
  let calls=0;
  const server=new Server({name:"local-assistant-test",version:"1"},{capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:"save_personal_task",description:"Save a reviewed personal plan",inputSchema:{type:"object",properties:{digest:{type:"string"}},required:["digest"],additionalProperties:false}}]}));
  server.setRequestHandler(CallToolRequestSchema,async ({params})=>{
    calls++;
    if(params.name!=="save_personal_task") return {isError:true,content:[{type:"text",text:"unknown"}]};
    try{
      const result=await run({action:"saveTask",...params.arguments});
      return {content:[{type:"text",text:JSON.stringify(result)}]};
    }catch{return {isError:true,content:[{type:"text",text:"rejected"}]};}
  });
  const client=new Client({name:"xingyao-test",version:"1"});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a),client.connect(b)]);
  t.after(async()=>{await client.close();await server.close();});
  const p=await run({action:"plan",projectId:draft.id,sourceIds:[],text:"完成虚构测试计划"});
  const catalog=[
    {id:"private-tasks",version:"v1",intent:"personal.save",tool:"save_personal_task"},
    {id:"deploy",version:"v1",intent:"production.deploy",tool:"deploy"},
  ];
  const cfg={sql,client,catalog,authorize:async({ctx,skill})=>ctx.memberId==="A"&&skill.id==="private-tasks",
    checkReceipt:async({skill,result})=>{
      const response=JSON.parse(result.content[0].text);
      const home=await run({action:"home"});
      const task=home.tasks.find(t=>t.id===response.task?.id);
      return task?{taskId:task.id,status:task.status}:null;
    },
  };
  const execute=runtime.createAssistantMcpExecutor(cfg);
  const payload={ctx,runId:randomUUID(),intent:"personal.save",args:{digest:p.digest}};
  const records=async()=> (await pg.query("select skill_id,tool,status,receipt from public.zm_assistant_execution where owner=$1",[principal(ctx)])).rows;
  const events=async()=> (await pg.query("select kind,details from public.zm_assistant_event where owner=$1 order by seq",[principal(ctx)])).rows;
  return {ctx,execute,payload,records,events,run,calls:()=>calls,cfg};
}

test("auto-select authorized skill; actual MCP SDK call saves an actual private task and verified receipt; replay is not a second call",async t=>{
  const f=await fixture(t);
  const result=await f.execute(f.payload);
  assert.equal(result.status,"verified");
  assert.equal(result.skillId,"private-tasks");
  assert.equal((await f.run({action:"home"})).tasks[0].id,result.receipt.taskId);
  assert.deepEqual(await f.execute(f.payload),result);
  assert.equal(f.calls(),1);
  const rows=await f.records();
  assert.equal(rows[0].status,"verified");
  assert.equal(rows[0].receipt.taskId,result.receipt.taskId);
  const events=await f.events();
  assert.deepEqual(events.map(e=>e.kind),["plan","skill.selected","tool.started","saveTask","tool.verified"]);
  assert.equal(events.at(-1).details.taskId,result.receipt.taskId);
  await assert.rejects(f.execute({...f.payload,args:{digest:"a".repeat(64)}}),{status:409});
  assert.equal(f.calls(),1);
  assert.doesNotMatch(JSON.stringify(rows),/完成虚构测试计划|digest/);
});

test("reject unauthorized deployment, other member, and forged owner before any protocol tool call",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.execute({...f.payload,intent:"production.deploy"}));
  await assert.rejects(f.execute({...f.payload,ctx:{...f.ctx,memberId:"B"}}));
  await assert.rejects(f.execute({...f.payload,args:{...f.payload.args,owner:"B"}}));
  const mismatched=runtime.createAssistantMcpExecutor({...f.cfg,catalog:[{id:"private-tasks",version:"v1",intent:"personal.save",tool:"deploy"}]});
  await assert.rejects(mismatched(f.payload));
  assert.equal(f.calls(),0);
  assert.deepEqual(await f.records(),[]);
});

test("successful protocol response without validated readback stays uncertain and is never blindly retried",async t=>{
  const f=await fixture(t);
  const execute=runtime.createAssistantMcpExecutor({...f.cfg,checkReceipt:async()=>null});
  const r=await execute(f.payload);
  assert.equal(r.status,"uncertain");
  assert.equal(r.receipt,null);
  assert.deepEqual(await execute(f.payload),r);
  assert.equal(f.calls(),1);
  assert.equal((await f.records())[0].status,"uncertain");
});
