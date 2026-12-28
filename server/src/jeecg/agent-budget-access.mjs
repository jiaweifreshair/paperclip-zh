// Called only for same-origin requests from a verified directory administrator.
// The native routes still enforce board access, validate data and record activity.
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export async function isAgentBudgetWrite(sql, company, { method, path, body }) {
  const base = "/api/companies/" + company + "/";
  if (method !== "POST" || !path.startsWith(base)) return false;
  const route = path.slice(base.length);
  if (route === "budgets/policies") {
    if (body?.scopeType !== "agent" || typeof body.scopeId !== "string" || !guid.test(body.scopeId)) return false;
    if ((body.metric ?? "billed_cents") !== "billed_cents" ||
        (body.windowKind ?? "calendar_month_utc") !== "calendar_month_utc") return false;
    const [agent] = await sql`select id from public.agents where company_id=${company} and id=${body.scopeId}`;
    return !!agent;
  }
  const incident = /^budget-incidents\/([^/]+)\/resolve$/.exec(route)?.[1];
  if (!incident || !guid.test(incident)) return false;
  const [row] = await sql`select b.id from public.budget_incidents b
    join public.agents a on b.scope_type='agent' and b.scope_id=a.id and b.company_id=a.company_id
    where b.company_id=${company} and b.id=${incident} and b.metric='billed_cents'
      and b.window_kind='calendar_month_utc'`;
  return !!row;
}
