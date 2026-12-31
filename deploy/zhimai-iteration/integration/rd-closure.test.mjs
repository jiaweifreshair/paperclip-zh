import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, cp, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createAssistantFlow } from '../../../server/src/jeecg/assistant-flow.mjs';
import { createDevLoop } from '../dev-loop.mjs';
import { requestFor } from '../import-client.mjs';
import { fingerprint, runLocalTests } from '../dev-test.mjs';
import { fixture } from './worker.mjs';
const digest=b=>createHash('sha256').update(b).digest('hex');
test('configured coding fixture: native workflow rejects failed candidate and verifies isolated deployment and acceptance', {skip:!process.env.ZM_RD_CASE_ASSETS}, async t=>{
  const inProcess = process.env.ZM_RD_TRANSPORT === 'in-process';
  const environment = inProcess ? 'isolated-in-process' : 'isolated-loopback';
  const archive=process.env.ZM_RD_CASE_ASSETS;
  assert(archive, 'set ZM_RD_CASE_ASSETS to a compatible test fixture');
  const work=await mkdtemp(join(tmpdir(),'rd-closure-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  const root=join(work,'source'); await cp(archive,root,{recursive:true});
  const f=await fixture(t), {scope,memberId,transport}=f;
  const env={...f.env,PAPERCLIP_TEST_ROOT:root};
  const native=requestFor(env.PAPERCLIP_URL,env.PAPERCLIP_TOKEN,transport);
  const call=(path,body)=>path==='projects/'+scope.projectId&&body===undefined?
    {id:scope.projectId,companyId:scope.companyId,status:'in_progress',archivedAt:null,pausedAt:null}:native.call(path,body);
  const req={requestId:randomUUID(),title:'验收示例：任务预览字段检查',objective:'预览需保留需求目标并能区分同名任务',acceptance:'目标变化或有序验收条件变化后，预览不同；完整回归全部通过。'};
  const start=await createAssistantFlow({...scope,userId:memberId,call}).start(req);
  const invoke=createDevLoop({env,transport,now:Date.now});
  const status=()=>invoke('zhimai_dev_status',{...scope,caseId:start.caseId});
  const log=[];
  const preview=async change=>{const s=await status(); return invoke('zhimai_dev_preview',{...scope,change:{...change,caseId:start.caseId,expectedRev:s.rev}})};
  const step=async change=>{const before=await status();const p=await preview(change); assert(!p.error,p.error);
    const after=await invoke('zhimai_dev_apply',{...scope,digest:p.digest,approved:true});assert(after.applied,after.error);assert(after.rev>before.rev);
    log.push({step:before.step,rev:after.rev,decision:change.decision??null,mode:'deterministic',test:after.test??null,artifact:after.artifact??null});
    return after;};
  const confirm=(stepCode,decision)=>step({action:'confirm',step:stepCode,decision,evidence:'隔离验收：测试人员确认本次证据，非生产审批。'});
  await step({action:'draft',step:'D00',evidence:'历史案例：同名任务无法区分需求目标及验收条件。'});
  await step({action:'draft',step:'D01',evidence:req.objective+'；'+req.acceptance});
  await confirm('G01','通过');
  const blueprint=join(root,'deploy/zhimai-iteration/blueprint.mjs'), original=await readFile(blueprint,'utf8');
  // Recover the already-fixed historical defect in a disposable variant only.
  const broken=original.replace('objective: goal,\n      acceptance,','objective: "固定目标",\n      acceptance: ["固定验收"],');
  assert.notEqual(broken,original); await writeFile(blueprint,broken);
  const bad=await fingerprint(root);
  await step({action:'develop',candidate:bad,evidence:'回归负对照：故意恢复任务目标及验收丢失问题。'});
  const failed=await step({action:'test',candidate:bad});
  assert.equal(failed.test.verdict,'fail');assert.equal(failed.test.failed,1);
  assert((await preview({action:'confirm',step:'G03',decision:'通过',evidence:'尝试错误放行，必须拒绝。'})).error);
  assert.equal((await confirm('G03','退回')).step,'D02');
  await writeFile(blueprint,original);
  const good=await fingerprint(root);assert.notEqual(good,bad);
  await step({action:'develop',candidate:good,evidence:'恢复历史通过版本的真实代码，目标和验收字段不再丢失。'});
  const passed=await step({action:'test',candidate:good});assert.equal(passed.test.passed,failed.test.passed+failed.test.failed);assert(passed.test.passed>=7);assert.equal(passed.test.failed,0);
  await confirm('G03','通过');
  const file=join(work,'rd-candidate.tar.gz');
  execFileSync('tar',['-czf',file,'-C',root,'.']);
  const artifact=digest(await readFile(file));
  await step({action:'preflight',candidate:good,artifact,environment,rollback:'停止隔离服务并恢复原制品；生产环境不变。',evidence:'真实制品文件已构建，解包至独立目录验收。'});
  await confirm('G04','批准发布');
  const deployed=join(work,'deployed');await mkdir(deployed);execFileSync('tar',['-xzf',file,'-C',deployed]);
  const suite=await runLocalTests(deployed);assert.equal(suite.candidate,good);assert.equal(suite.verdict,'pass');
  const {createService}=await import(pathToFileURL(join(deployed,'deploy/zhimai-iteration/mcp.mjs')).href);
  const svc=createService({env:{}}), example=JSON.parse(await readFile(join(deployed,'skills/paperclip-zh-configure/references/example.json'),'utf8'));
  const inspect = async path => {
    if (path === '/health') return {candidate:await fingerprint(deployed),artifact:digest(await readFile(file)),ok:true};
    if (path === '/plan') return svc.invoke('zhimai_plan',{request:example});
    throw new Error('Unknown route');
  };
  let request = inspect;
  if (!inProcess) {
    const http=createServer(async(req,res)=>{
      try {res.end(JSON.stringify(await inspect(req.url)));}
      catch {res.statusCode=500;res.end();}
    });
    await new Promise((resolve,reject)=>{http.once('error',reject);http.listen(0,'127.0.0.1',resolve);});
    t.after(()=>http.close());
    const origin='http://127.0.0.1:'+http.address().port;
    request=async path=>(await fetch(origin+path)).json();
  }
  const health=await request('/health');assert.deepEqual(health,{candidate:good,artifact,ok:true});
  await step({action:'release',artifact,deployed:health.artifact,health:'pass',receipt:environment+' 健康检查 '+artifact.slice(0,16),evidence:'已从独立部署目录实测健康状态和制品摘要。'});
  await confirm('G_RELEASE','已上线');
  const plan=await request('/plan');assert.equal(plan.plan.task.objective,example.objective);assert.deepEqual(plan.plan.task.acceptance,example.acceptance);
  await step({action:'verify',artifact,evidence:'独立部署的计划接口返回正确目标和有序验收条件，完整回归全部通过。'});
  await confirm('G05','通过');
  const final=await step({action:'deliver',decision:'accept',evidence:'隔离验收签收：实际版本一致、复验通过。'});
  assert(final.accepted);assert.equal(final.state,'done');assert.equal(final.step,null);
  assert.equal(f.issues.get(start.issueId).status,'done');
  const events=await f.events();
  const record={...scope,caseId:start.caseId,issueId:start.issueId,definitionVersion:'rd-iteration-v1',requirement:req,history:log,final,events,environment,approvalMode:'fixture'};
  if(process.env.ZM_RD_EVIDENCE)await writeFile(process.env.ZM_RD_EVIDENCE,JSON.stringify(record,null,2));
  console.log('RD_CLOSURE',JSON.stringify({caseId:start.caseId,transitions:log.length,cards:f.cards.length,wakeups:f.wakeups.length,bad,good,artifact,accepted:final.accepted}));
});
