// Native RD cases keep their own approvals. A read-only assignment must never
// acquire a collaboration route, which would enable a different action model.
export async function assignedRdTasks(query, ns, company, member) {
  const user = "jeecg:" + company + ":" + member;
  const rows = await query(
    `SELECT f.id, f.scene, f.rev, f.created_at AS "createdAt", i.identifier AS issue, i.title,
       p.name || ' · ' || (d.spec->'steps'->f.next_index->>'name') || '（只读）' AS name,
       CASE WHEN f.state='review' THEN 'review' ELSE 'queued' END AS phase,
       1 + (SELECT count(*)::int FROM ${ns}.flow_steps prior
            WHERE prior.company_id=f.company_id AND prior.case_id=f.id AND prior.step_index=f.next_index
              AND prior.kind IN ('draft','confirmed')) AS round
     FROM public.issues i
     JOIN public.projects p ON p.company_id=i.company_id AND p.id=i.project_id
     JOIN public.company_memberships m ON m.company_id=p.company_id AND m.principal_type='user'
       AND m.principal_id=$2 AND m.status='active'
     JOIN public.project_access_members a ON a.company_id=p.company_id AND a.project_id=p.id
       AND a.subject_type='user' AND a.subject_id=$2
     JOIN ${ns}.flow_cases f ON f.company_id=i.company_id AND f.linked_issue_id=i.id
       AND f.id::text=i.origin_id AND f.scene='rd_'||replace(p.id::text,'-','')
     JOIN ${ns}.flow_definitions d ON d.company_id=f.company_id AND d.id=f.definition_id
       AND d.scene=f.scene AND d.version=f.definition_version AND d.enabled
     JOIN ${ns}.org_member_roles r ON r.company_id=f.company_id AND r.user_id=$2
       AND r.role_key=d.spec->'steps'->f.next_index->>'role' AND r.status='active'
     WHERE i.company_id=$1 AND i.assignee_user_id=$2 AND i.responsible_user_id=$2
       AND i.visibility='private' AND i.privacy_root_issue_id=i.id AND i.privacy_parent_issue_id IS NULL
       AND i.scope='board' AND i.origin_kind='plugin:zhimai.plugin-org:flow_case'
       AND i.hidden_at IS NULL AND i.harness_kind IS NULL AND i.status IN ('todo','in_progress','in_review')
       AND p.visibility='private' AND p.privacy_owner_user_id=$2 AND p.archived_at IS NULL AND p.paused_at IS NULL
       AND f.definition_version='rd-iteration-v1' AND f.state IN ('draft_pending','review')
       AND NOT f.manual_transfer AND f.delivery IS NULL
       AND NOT EXISTS (SELECT 1 FROM ${ns}.collaboration_routes route WHERE route.case_id=f.id)
     ORDER BY f.created_at DESC, f.id`,
    [company, user],
  );
  return rows.map((row) => ({ ...row, trace: [], actions: [] }));
}
