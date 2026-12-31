import { check } from "../services/collaboration/errors.mjs";

// Both routes run after the live Jeecg session and same-origin checks. A task
// session never grants access to the administrator's conversation.
function boardCompany(req, { session, directory }) {
  const company = session?.scope?.company;
  if (req.nuphosWeb || req.get("Authorization") || !directory?.admin ||
      !session?.board?.id || session.board.company !== company) return null;
  return company;
}

export function organizationChatAccess(sql, ns, registered) {
  // Recheck the live binding on discovery and first send. An administrator
  // may have disabled the role or changed its adapter after server startup.
  async function available(company) {
    if (!registered || registered.companyId !== company) return false;
    const [row] = await sql.unsafe(
      `SELECT a.id FROM public.agents a
       JOIN public.companies c ON c.id=a.company_id AND c.status='active'
       JOIN ${ns}.org_identities i ON i.company_id=a.company_id AND i.agent_id=a.id
       WHERE a.company_id=$1 AND a.id=$2 AND a.role='general'
         AND i.role_key='general' AND i.status='active' AND i.owned_by_company
         AND a.status IN ('active','idle','running') AND a.lifecycle_state='ready'
         AND a.lifecycle_holds='[]' AND a.adapter_type='process'
         AND a.adapter_config->>'organizationChat'=CAST(a.id AS TEXT)
       LIMIT 1`,
      [company, registered.agentId],
    );
    return row?.id === registered.agentId;
  }

  return {
    async status(req, auth) {
      const companyId = boardCompany(req, auth);
      check(companyId, "仅协同管理员可操作");
      check(req.body?.companyId === companyId && Object.keys(req.body).length === 1,
        "工作区已切换，请刷新后重试");
      if (!await available(companyId)) return { companyId, agentId: null };
      const { agentId, provider, model } = registered;
      return { companyId, agentId, provider, model };
    },
    // Permit only the native empty-body ensure call. The native board still
    // checks company and conversation access and owns creation and audit.
    async isEnsure(req, auth) {
      if (!registered || req.method !== "POST" || req.path !== req.originalUrl ||
          req.originalUrl !== `/api/companies/${registered.companyId}/chats/${registered.agentId}` ||
          !req.is("application/json") || !req.body || typeof req.body !== "object" ||
          Array.isArray(req.body) || Object.keys(req.body).length !== 0) return false;
      return available(boardCompany(req, auth));
    },
  };
}
