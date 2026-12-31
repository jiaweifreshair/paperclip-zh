import test from 'node:test';import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';import {createServer} from 'node:http';
import {syncRdOntology} from './rd-ontology.mjs';
test('optional bridge: never blocks normal work, only sends verified final receipt to pinned loopback',async t=>{
 const r=process.env.ZM_RD_EVIDENCE ? JSON.parse(await readFile(process.env.ZM_RD_EVIDENCE,'utf8')).final : {
 companyId:randomUUID(),projectId:randomUUID(),caseId:randomUUID(),issueId:randomUUID(),rev:12,state:'done',
 accepted:true,verified:true,candidate:'b'.repeat(64),artifact:'c'.repeat(64),
 test:{candidate:'b'.repeat(64),verdict:'pass',passed:1,failed:0},
 release:{deployed:'c'.repeat(64),health:'pass',matched:true},
 history:['D00','D01','G01','D02','D03','G03','D04','G04','RELEASE','G_RELEASE','D05','G05'],
 };let calls=0;
 const secret='test-secret-123456789012345678901234567890';
 const server=createServer(async(req,res)=>{calls++;assert.equal(req.headers.authorization,'Bearer '+secret);
 const body=JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString());
 assert.equal(body.caseId,r.caseId);assert.equal(body.definitionVersion,'rd-iteration-v1');
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({caseId:body.caseId,rev:body.rev,review:'pending',digest:'a'.repeat(64)}));});
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));t.after(()=>server.close());
 const env={PAPERCLIP_RD_ONTOLOGY_ORIGIN:'http://127.0.0.1:'+server.address().port,PAPERCLIP_RD_ONTOLOGY_SECRET:secret};
 assert.equal((await syncRdOntology({},r)).state,'not_configured');
 assert.equal((await syncRdOntology(env,{...r,accepted:false})).state,'not_ready');
 assert.equal((await syncRdOntology({...env,PAPERCLIP_RD_ONTOLOGY_ORIGIN:'https://evil.invalid'},r)).state,'invalid_config');
 assert.equal(calls,0);
 assert.equal((await syncRdOntology(env,r)).state,'received');assert.equal(calls,1);
});
