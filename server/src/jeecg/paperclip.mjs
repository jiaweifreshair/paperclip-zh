import { fileURLToPath } from "node:url";
import { createDb } from "@paperclipai/db";
import { createApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import { createStorageServiceFromConfig } from "../storage/index.ts";
import { createDecisionWakeOriginAgent } from "../services/decision-wakeup.ts";
import { ns, check } from "../services/collaboration/routing.mjs";

// Lookup only. Employees do not receive an operator seat.
export async function organizationScope(sql, who, issuer) {
  const [org] = await sql.unsafe(
    `select d.company_id,c.issue_prefix from ${ns}.jeecg_directory d
     join public.companies c on c.id=d.company_id where issuer=$1 and tenant=$2 and c.status='active'`,
    [issuer, who.tenant],
  );
  check(org?.issue_prefix, "请先关联组织和工作区");
  if (process.env.ZM_COMPANY_ID)
    check(org.company_id === process.env.ZM_COMPANY_ID, "当前组织与部署工作区不匹配");
  return { company: org.company_id, prefix: org.issue_prefix };
}
// Native Paperclip still owns its board, agent registry, user references and company boundary.
// No passwords, auth accounts or permanent local-admin grants are created.
export async function bindBoard(sql, who, issuer) {
  check(who.admin, "当前身份没有协同管理权限");
  return sql.begin(async (tx) => {
    const { company, prefix } = await organizationScope(tx, who, issuer);
    const id = "jeecg:" + company + ":" + who.me.id;
    const email = encodeURIComponent(who.me.id) + "@" + company + ".invalid";
    await tx`insert into public."user"(id,name,email,email_verified,created_at,updated_at)
      values(${id},${who.me.name},${email},false,now(),now())
      on conflict(id) do update set name=excluded.name,updated_at=now()`;
    const [membership] = await tx`insert into public.company_memberships as m(company_id,principal_type,principal_id,status,membership_role)
      values(${company},'user',${id},'active','admin')
      on conflict(company_id,principal_type,principal_id) do update
      set membership_role=case when m.membership_role='owner' then 'owner' else 'admin' end,updated_at=now()
      where m.status='active' and m.membership_role in ('operator','admin','owner')
      returning membership_role`;
    check(membership, "当前工作区管理员资格已停用或受限");
    // These are company grants on the directory principal only. Preserve explicit scopes.
    const grants = await tx`insert into public.principal_permission_grants
      (company_id,principal_type,principal_id,permission_key,granted_by_user_id)
      select ${company},'user',${id},k,${id} from unnest(array[
        'agents:create','agents:read','agents:configure','skills:create','audit:view_agent_actions'
      ]) as granted(k)
      on conflict(company_id,principal_type,principal_id,permission_key) do nothing returning permission_key`;
    if (grants.length) {
      await tx.unsafe(`insert into ${ns}.company_events(company_id,event_type,entity_type,entity_id,payload)
        values ($1,'collaboration.admin.bound','member',$2,$3::text::jsonb)`,
        [company,id,JSON.stringify({actor:id,grants:grants.map(g=>g.permission_key)})]);
    }
    return { id, prefix, company };
  });
}

export async function nativeBoard(port, origin) {
  const db = createDb(process.env.DATABASE_URL);
  return createApp(db, {
    serverPort: port,
    uiMode: "none",
    deploymentMode: "authenticated",
    deploymentExposure: "private",
    bindHost: "127.0.0.1",
    allowedHostnames: [origin.hostname],
    authPublicBaseUrl: origin.origin,
    authReady: true,
    directoryManaged: true,
    companyDeletionEnabled: false,
    managedPluginAutoInstall: ["zhimai-org"],
    bundledPluginCatalogRoot: fileURLToPath(
      new URL("../../../packages/plugins/", import.meta.url),
    ),
    announcements: { enabled: false },
    storageService: createStorageServiceFromConfig(loadConfig()),
    decisionServiceOptions: {
      wakeOriginAgent: createDecisionWakeOriginAgent(null),
    },
    resolveSession: async (req) => req.boundOrganizationSession ?? null,
  });
}
