// Runs on disposable hosts only. The handoff file lives inside the encrypted snapshot.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const origin = "http://127.0.0.1:3100";
const random = () => randomBytes(32).toString("hex");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const ns = "plugin_zhimai_org_52870edbee";
const [mode, file] = process.argv.slice(2);
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
assert.ok(file && ["source", "target"].includes(mode));
function sql(input) {
  return execFileSync("docker", ["compose", "exec", "-T", "postgres", "psql",
    "-X", "-qAt", "-U", "paperclip", "-d", "paperclip", "-v", "ON_ERROR_STOP=1"],
    { input, encoding: "utf8", stdio: "pipe" }).trim();
}

async function api(origin,route,{cookie,token,body,expected=200,accept}={}) {
  const r=await fetch(origin+route,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(15000),redirect:'manual',
    headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{}),...(accept?{Accept:accept}:{})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})})
  const data=await r.json().catch(()=>null)
  assert.ok([expected].flat().includes(r.status),route+' HTTP '+r.status+' expected '+expected)
  return {data,status:r.status,location:r.headers.get('location'),cookie:r.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')}
}
async function mcpConnection(origin,user,companyId) {
  const redirect_uri='http://127.0.0.1:41812/callback', resource=origin+'/mcp/paperclip'
  const client_id=(await api(origin,'/mcp/oauth/register',{body:{client_name:'Isolated Phase 1 test',redirect_uris:[redirect_uri]},expected:201})).data.client_id
  const code_verifier=random(), state=random()
  const q=new URLSearchParams({client_id,redirect_uri,resource,scope:'paperclip:read paperclip:write paperclip:configure offline_access',state,
    response_type:'code',code_challenge:createHash('sha256').update(code_verifier).digest('base64url'),code_challenge_method:'S256',company_id:companyId})
  const redirect=await fetch(origin+'/mcp/oauth/authorize?'+q,{redirect:'manual',signal:AbortSignal.timeout(10000)})
  assert.equal(redirect.status,303)
  const target=new URL(redirect.headers.get('location'),origin)
  assert.equal(target.origin,origin)
  assert.match(target.pathname,/^\/mcp-connect\/[a-zA-Z0-9_-]+$/)
  const consent=(await api(origin,'/api/mcp/requests/'+target.pathname.split('/').at(-1)+'/consent',{cookie:user.cookie,body:{decision:'approve',companyId,allowWrites:true,allowConfiguration:true}})).data
  const cb=new URL(consent.redirectUrl)
  assert.ok(cb.searchParams.get('state')===state && cb.searchParams.get('code'))
  const token=(await api(origin,'/mcp/oauth/token',{body:{grant_type:'authorization_code',client_id,redirect_uri,resource,code:cb.searchParams.get('code'),code_verifier}})).data.access_token
  assert.ok(token)
  let seq=0
  return async (name,args={})=>{
    const body={jsonrpc:'2.0',id:++seq,method:name?'tools/call':'tools/list',params:name?{name:'plugin_zhimai_plugin-org__zhimai_'+name,arguments:args}:{}}
    const result=(await api(origin,'/mcp/paperclip',{token,body,accept:'application/json, text/event-stream'})).data.result
    if(!name) return result.tools.map(x=>x.name)
    if(!result?.structuredContent) throw Error('MCP result missing '+name)
    return result.structuredContent
  }
}
const material={支付单号:'PAY-LIVE-01',退款号:'REF-LIVE-01',回执支付单号:'PAY-LIVE-01',回执退款号:'REF-LIVE-01',核准分:'18800',已退分:'18800',渠道终态:'已到账',入账凭证:'RCPT-LIVE-01'}
const spec={scene:'refund-live',name:'退款核销实机闭环',steps:[
  {code:'O09',name:'退款核销核算',mode:'compute',role:'finance',roleName:'财务复核',requiredFields:Object.keys(material),calculatorPack:'haohu-ecommerce-v1'},
  {code:'G02',name:'财务主管放行',mode:'gate',role:'lead',roleName:'负责人',options:['通过','退回']}
]}

async function connect(cookie, company) {
  const call = await mcpConnection(origin, { cookie }, company);
  for (let i = 0; ; ++i) {
    if ((await call()).includes("plugin_zhimai_plugin-org__zhimai_flow_read")) break;
    assert.ok(i < 30, "Plugin did not register after startup");
    await delay(1000);
  }
  return async (name, args) => {
    const result = await call(name, args);
    assert.equal(result.outcome, "ok", "MCP " + name);
    return result.data;
  };
}

function receipt(caseId) {
  assert.match(caseId, /^[a-f0-9-]{36}$/);
  return sql(`SELECT c.rev, c.state, i.status,
      (SELECT count(*) FROM ${ns}.flow_steps WHERE case_id = c.id),
      (SELECT count(*) FROM ${ns}.decision_memories WHERE company_id = c.company_id)
    FROM ${ns}.flow_cases c JOIN issues i ON i.id = c.linked_issue_id WHERE c.id = '${caseId}'`);
}

const keyHash = () => hash(readFileSync(process.env.PAPERCLIP_DATA_DIR + "/instances/default/secrets/master.key"));
const host = process.env.HOST_DIGEST;
assert.match(host, /^[0-9a-f]{64}$/);
const cluster = sql("SELECT system_identifier FROM pg_control_system()");
assert.match(cluster, /^\d+$/);
const version = sql("SHOW server_version");
assert.match(version, /^18\./);
const health = (await api(origin, "/api/health")).data;
assert.equal(health.status, "ok");
assert.equal(health.deploymentMode, "authenticated");
console.log(JSON.stringify({ mode, host, cluster, version, sha: process.env.GITHUB_SHA, health: "ok authenticated" }));

if (mode === "source") {
  const password = random(), secret = random(), email = "fixture@drill.invalid";
  const {cookie, data} = await api(origin, "/api/auth/sign-up/email", {
    body: { email, password, name: "Recovery fixture" },
  });
  assert.ok(cookie);
  assert.match(data.user.id, /^[a-zA-Z0-9_-]+$/);
  sql(`INSERT INTO instance_user_roles (id,user_id,role) VALUES(gen_random_uuid(),'${data.user.id}','instance_admin') ON CONFLICT DO NOTHING`);
  const company = (await api(origin, "/api/companies", {
    cookie, body: { name: "Recovery fixture" }, expected: 201,
  })).data.id;
  await api(origin, "/api/companies/" + company + "/secrets", {
    cookie, body: { name: "DR_FIXTURE", value: secret }, expected: 201,
  });
  const plugin = (await api(origin, "/api/plugins/install", {
    cookie, body: {packageName: "/app/packages/plugins/plugin-zhimai-org", isLocalPath: true}, expected: [200, 201],
  })).data;
  assert.equal(plugin.pluginKey, "zhimai.plugin-org");
  assert.equal(plugin.status, "ready");
  const call = await connect(cookie, company);
  await call("admin_bootstrap");
  await call("flow_install", { version: "v1", plans: [spec] });
  const start = await call("flow_start", {
    scene: spec.scene, version: "v1", createTrackingIssue: true, materials: material, idempotencyKey: "dr-start",
  });
  assert.equal(start.case.state, "review");
  assert.equal(start.currentStep.code, "G02");
  const caseId = start.case.id;
  const before = receipt(caseId);
  assert.equal(before, start.case.rev + "|review|in_review|1|0");
  writeFileSync(file, JSON.stringify({ host, cluster, email, password, secret, company, caseId,
    before, key: keyHash(), sha: process.env.GITHUB_SHA }), {mode: 0o600, flag: "wx"});
  console.log("CHECKPOINT", before);
} else {
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const { email, password, company, caseId, secret } = saved;
  assert.equal(saved.sha, process.env.GITHUB_SHA);
  assert.notEqual(saved.host, host);
  assert.notEqual(saved.cluster, cluster);
  assert.equal(receipt(caseId), saved.before);
  assert.ok(keyHash() === saved.key, "Restored master key differs");
  const encrypted = sql(`SELECT material FROM company_secret_versions WHERE value_sha256='${hash(secret)}'`);
  assert.ok(encrypted && !encrypted.includes(secret));
  const probe = `import {createLocalEncryptedCipher} from "/app/server/dist/secrets/local-encrypted-provider.js";
    import {readFileSync} from "node:fs";
    const {material, secret} = JSON.parse(readFileSync(0, "utf8"));
    if (createLocalEncryptedCipher("read", {readOnly:true}).decrypt(material) !== secret) process.exit(1);`;
  execFileSync("docker", ["compose", "exec", "-T", "-u", "node", "paperclip", "node", "--input-type=module", "-e", probe],
    {input: JSON.stringify({material: JSON.parse(encrypted),secret}), stdio:"pipe"});
  const {cookie} = await api(origin, "/api/auth/sign-in/email", {body: {email,password}});
  assert.ok(cookie);
  const call = await connect(cookie, company);
  const view = await call("flow_read", {caseId});
  assert.equal(view.currentStep.code, "G02");
  assert.equal(view.case.rev + "|review|in_review|1|0", saved.before);
  const done = await call("flow_submit", { caseId, expectedRev: view.case.rev, action: "confirm",
    decision: "通过", proof: "恢复后复核账单与凭证一致", idempotencyKey: "dr-confirm" });
  assert.equal(done.case.state, "done");
  const deliver = { caseId, expectedRev: done.case.rev, decision: "accept", proof: "恢复后交付验收通过", idempotencyKey: "dr-deliver" };
  const result = await call("flow_deliver", deliver);
  assert.equal(result.case.delivery.decision, "accept");
  const after = receipt(caseId);
  assert.equal(after, result.case.rev + "|done|done|2|1");
  await call("flow_deliver", deliver);
  assert.equal(receipt(caseId), after);
  console.log("CROSS_HOST_RECOVERY_PASSED", JSON.stringify({ source: saved.host, target: host, before: saved.before,
    after, distinctClusters: true, masterKeyMatched: true, secretDecrypted: true, replayIdempotent: true }));
}
