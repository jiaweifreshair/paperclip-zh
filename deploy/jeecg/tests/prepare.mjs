// Only for a newly migrated EMPTY Paperclip DB. Provision real agents and directory mapping.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
const db = new URL("../../../packages/db/package.json", import.meta.url);
const postgres = createRequire(db)("postgres");
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
try {
  await sql.begin(async (tx) => {
    const [ok] =
      await tx`select current_database() db, (select count(*) from public.companies) as n`;
    if (
      process.env.ZM_LOCAL_TEST !== "1" ||
      new URL(process.env.DATABASE_URL).hostname !== "127.0.0.1" ||
      process.env.ZM_EMPTY_DEMO !== "1" ||
      ok.db !== "zhimai_flows" ||
      Number(ok.n) !== 0
    )
      throw Error("需要独立空库");
    const [installed] =
      await tx`SELECT status FROM public.plugins WHERE plugin_key='zhimai.plugin-org'`;
    if (installed?.status !== "ready")
      throw Error("请先启动组织版 Paperclip 并等待插件安装完成");
    const [org] =
      await tx`insert into public.companies(name,issue_prefix) values ('湖畔零售 · 联调组织','CMP') returning id`;
    await tx`insert into plugin_zhimai_org_52870edbee.jeecg_directory(company_id,issuer,tenant)
   values (${org.id},${process.env.JEECG_URL},731)`;
    await tx`INSERT INTO plugin_zhimai_org_52870edbee.org_admins (company_id,user_id)
   VALUES (${org.id},${"jeecg:" + org.id + ":member1"})`;
    for (const [role, name] of [
      ["ops", "运营总助"],
      ["product", "商品运营"],
      ["finance", "财务复核"],
      ["creative", "内容策划"],
    ]) {
      const [agent] =
        await tx`insert into public.agents(company_id,name,status) values (${org.id},${name},'idle') returning id`;
      await tx`insert into plugin_zhimai_org_52870edbee.org_identities(id,company_id,role_key,display_name,agent_id)
    values (${randomUUID()},${org.id},${role},${name},${agent.id})`;
    }
    console.log("组织已初始化，四个独立岗位，未预置协同分工或任务");
  });
} finally {
  await sql.end();
}
