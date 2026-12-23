-- Stage 7: Human member business-role RBAC bindings & orchestration outbox under isolated plugin namespace.
-- Zero modifications to Paperclip core tables.

CREATE TABLE plugin_zhimai_org_52870edbee.org_member_roles (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  role_key text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  granted_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, role_key)
);

CREATE INDEX zhimai_org_member_roles_company_user_idx
  ON plugin_zhimai_org_52870edbee.org_member_roles (company_id, user_id, status);

CREATE TABLE plugin_zhimai_org_52870edbee.flow_orchestration_outbox (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  case_id uuid NOT NULL REFERENCES plugin_zhimai_org_52870edbee.flow_cases(id) ON DELETE CASCADE,
  case_rev integer NOT NULL,
  step_code text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, case_id, case_rev, step_code, kind)
);

CREATE INDEX zhimai_flow_outbox_company_status_idx
  ON plugin_zhimai_org_52870edbee.flow_orchestration_outbox (company_id, status, updated_at);
