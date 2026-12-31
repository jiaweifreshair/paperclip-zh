import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { collaborate } from "../../../server/src/services/collaboration/routing.mjs";

test("private RD assignments follow live employee access without creating a collaboration route", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const ns = "plugin_zhimai_org_52870edbee";
  const company = randomUUID(), other = randomUUID(), project = randomUUID();
  const member = randomUUID(), user = "jeecg:" + company + ":" + member;
  const id = randomUUID(), issue = randomUUID(), def = randomUUID();
  const scene = "rd_" + project.replaceAll("-", ""), role = "rd_biz_" + scene.slice(3);
  await pg.exec(`
    CREATE SCHEMA ${ns};
    CREATE TABLE companies(id uuid PRIMARY KEY, status text);
    CREATE TABLE agents(id uuid PRIMARY KEY, company_id uuid);
    CREATE TABLE projects(id uuid, company_id uuid, name text, privacy_owner_user_id text, visibility text, archived_at timestamptz, paused_at timestamptz);
    CREATE TABLE project_access_members(company_id uuid, project_id uuid, subject_type text, subject_id text);
    CREATE TABLE company_memberships(company_id uuid, principal_type text, principal_id text, status text);
    CREATE TABLE issues(id uuid PRIMARY KEY, company_id uuid, project_id uuid, title text, identifier text,
      assignee_user_id text, responsible_user_id text, visibility text, status text, scope text, origin_kind text,
      origin_id text, privacy_root_issue_id uuid, privacy_parent_issue_id uuid, hidden_at timestamptz, harness_kind text);
  `);
  const migrations = new URL("../../../packages/plugins/plugin-zhimai-org/migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).sort())
    if (name.endsWith(".sql")) await pg.exec(await readFile(new URL(name, migrations), "utf8"));
  await pg.exec(`
    INSERT INTO companies VALUES ('${company}','active'), ('${other}','active');
    INSERT INTO projects VALUES ('${project}','${company}','研发验收','${user}','private');
    INSERT INTO company_memberships VALUES ('${company}','user','${user}','active');
    INSERT INTO project_access_members VALUES ('${company}','${project}','user','${user}');
    INSERT INTO issues VALUES ('${issue}','${company}','${project}','验收单','ZM-8','${user}','${user}',
      'private','todo','board','plugin:zhimai.plugin-org:flow_case','${id}','${issue}');
    INSERT INTO ${ns}.org_member_roles(company_id,user_id,role_key) VALUES ('${company}','${user}','${role}');
    INSERT INTO ${ns}.flow_definitions(id,company_id,scene,version,name,spec)
      VALUES ('${def}','${company}','${scene}','rd-iteration-v1','验收流程','{"steps":[{"role":"${role}","name":"运营提报","code":"D00"}]}');
    INSERT INTO ${ns}.flow_cases(id,company_id,definition_id,scene,definition_version,name,state,next_index,linked_issue_id,materials)
      VALUES ('${id}','${company}','${def}','${scene}','rd-iteration-v1','验收流程','draft_pending',0,'${issue}','{"private":"never return"}');
  `);
  const query = async (sql, args) => (await pg.query(sql, args)).rows;
  await pg.exec(`
    INSERT INTO ${ns}.jeecg_directory VALUES ('${company}','test',1), ('${other}','test',2);
    ALTER TABLE agents ADD COLUMN status text, ADD COLUMN runtime_config jsonb, ADD COLUMN adapter_config jsonb,
      ADD COLUMN title text, ADD COLUMN capabilities text, ADD COLUMN budget_monthly_cents integer,
      ADD COLUMN spend_month_utc text, ADD COLUMN spent_monthly_cents numeric;
    CREATE TABLE budget_policies(id uuid, company_id uuid, scope_type text, scope_id uuid, metric text, window_kind text,
      is_active boolean, hard_stop_enabled boolean, amount int);
  `);
  const db = {begin: (fn)=>fn({unsafe:query})};
  const auth = {admin:false, organization:'Isolated',me:{id:member,departments:[],name:'测试'}, departments:[],tenant:1};
  const read = async (c=company,m=member) => (await collaborate(db,{...auth,tenant:c===company?1:2,me:{...auth.me,id:m}},"test","state",{view:"client",companyId:c})).tasks;
  const rows = await read();
  assert.equal(rows.length, 1);
  await assert.rejects(collaborate(db,auth,'test','run',{id,rev:1}), /任务不存在/);
  await assert.rejects(collaborate(db,auth,'test','accept',{id,rev:1}), /任务不存在/);
  await assert.rejects(collaborate(db,auth,'test','state',{view:"admin"}), /协同管理员/);
  assert.equal(rows[0].id, id);
  assert.equal(rows[0].issue, "ZM-8");
  assert.equal(rows[0].title, "验收单");
  assert.match(rows[0].name, /运营提报/);
  assert.deepEqual(rows[0].actions, []);
  assert.doesNotMatch(JSON.stringify(rows), /never return/);
  assert.deepEqual(await read(), rows);
  assert.deepEqual(await read(other), []);
  assert.deepEqual(await read(company, randomUUID()), []);
  for (const change of [
    "UPDATE company_memberships SET status='inactive'",
    "UPDATE projects SET privacy_owner_user_id='someone-else'",
    "UPDATE projects SET archived_at=now()",
    "UPDATE project_access_members SET subject_type='agent'",
    "UPDATE project_access_members SET subject_id='someone-else'",
    "UPDATE issues SET assignee_user_id='someone-else'",
    "UPDATE issues SET responsible_user_id='someone-else'",
    "UPDATE issues SET company_id='" + other + "'",
    "UPDATE issues SET privacy_root_issue_id=gen_random_uuid()",
    "UPDATE issues SET origin_id='another-case'",
    "UPDATE issues SET hidden_at=now()",
    "UPDATE issues SET harness_kind='test'",
    "UPDATE issues SET status='cancelled'",
    "UPDATE " + ns + ".org_member_roles SET status='revoked'",
    "UPDATE " + ns + ".flow_definitions SET enabled=false",
    "UPDATE " + ns + ".flow_cases SET manual_transfer=true",
  ]) {
    await pg.exec("BEGIN; " + change);
    assert.deepEqual(await read(), [], change);
    await pg.exec("ROLLBACK");
  }
  assert.deepEqual(await read(), rows);
  assert.deepEqual(await query("SELECT case_id FROM " + ns + ".collaboration_routes"), []);
});
