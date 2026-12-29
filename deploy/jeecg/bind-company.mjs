import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// Only for a new organization instance. Never adopt, overwrite or delete another tenant's company.
export async function provision(db, env, initialize = false) {
  const { ZM_COMPANY_ID: company, ZM_TENANT: raw, JEECG_URL: issuer } = env;
  const tenant = Number(raw);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      company,
    ) ||
    !Number.isSafeInteger(tenant) ||
    tenant < 1 ||
    tenant > 2147483647 ||
    String(tenant) !== raw
  )
    throw Error("请核对公司 UUID 和 JeecgBoot 租户号");
  const u = new URL(issuer);
  if (
    (u.protocol !== "https:" &&
      !(u.protocol === "http:" && u.hostname === "127.0.0.1")) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.href.replace(/\/$/, "") !== issuer
  )
    throw Error("请核对 JeecgBoot 服务地址");
  return db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(13014052)`;
    const [plugin] =
      await tx`select status from public.plugins where plugin_key='zhimai.plugin-org'`;
    if (plugin?.status !== "ready") throw Error("请等待组织插件完成迁移");
    const rows =
      await tx`select c.id,c.status,d.tenant,d.issuer from public.companies c
      left join plugin_zhimai_org_52870edbee.jeecg_directory d on d.company_id=c.id limit 2`;
    if (rows.length) {
      if (
        rows.length === 1 &&
        rows[0].id === company &&
        rows[0].status === "active" &&
        rows[0].tenant === tenant &&
        rows[0].issuer === issuer
      )
        return "组织绑定已核对";
      throw Error("已有公司或组织绑定不一致，未做修改");
    }
    if (!initialize)
      throw Error("空库尚未绑定，确认目标后使用 --initialize-empty");
    const name = env.ZM_COMPANY_NAME?.trim(),
      prefix = env.ZM_COMPANY_PREFIX;
    if (
      !name ||
      name.length > 100 ||
      !/^[A-Z][A-Z0-9]{1,9}$/.test(prefix ?? "")
    )
      throw Error("请提供公司名称和大写工作区前缀");
    await tx`insert into public.companies(id,name,issue_prefix) values(${company},${name},${prefix})`;
    await tx`insert into plugin_zhimai_org_52870edbee.jeecg_directory(company_id,issuer,tenant)
             values(${company},${issuer},${tenant})`;
    return "已初始化空工作区和唯一组织映射";
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (!process.env.DATABASE_URL) throw Error("缺少专用 Paperclip 数据库");
  const postgres = createRequire(
    new URL("../../packages/db/package.json", import.meta.url),
  )("postgres");
  const db = postgres(process.env.DATABASE_URL, { max: 1 });
  try {
    console.log(
      await provision(
        db,
        process.env,
        process.argv.length === 3 && process.argv[2] === "--initialize-empty",
      ),
    );
  } finally {
    await db.end();
  }
}
