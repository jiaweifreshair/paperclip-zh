-- Stage 2-6 tables for zhimai.plugin-org under isolated plugin namespace.
-- Zero modifications to Paperclip core tables.

CREATE TABLE plugin_zhimai_org_52870edbee.org_admins (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  role text NOT NULL DEFAULT 'admin',
  status text NOT NULL DEFAULT 'active',
  handed_over_to text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);

CREATE TABLE plugin_zhimai_org_52870edbee.org_identities (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  role_key text NOT NULL,
  display_name text NOT NULL,
  agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active',
  owned_by_company boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, role_key)
);

CREATE TABLE plugin_zhimai_org_52870edbee.flow_idempotency (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  case_id uuid,
  action text NOT NULL,
  status text NOT NULL DEFAULT 'completed',
  args_hash text NOT NULL DEFAULT '',
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, idempotency_key)
);

CREATE TABLE plugin_zhimai_org_52870edbee.business_entities (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  entity_type text NOT NULL,
  entity_code text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  grants jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_id uuid REFERENCES plugin_zhimai_org_52870edbee.feishu_sources(id) ON DELETE SET NULL,
  source_rev integer NOT NULL DEFAULT 1,
  valid_until_ms bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, entity_type, entity_code)
);

CREATE INDEX zhimai_business_entities_lookup_idx
  ON plugin_zhimai_org_52870edbee.business_entities (company_id, entity_type, entity_code);

CREATE TABLE plugin_zhimai_org_52870edbee.decision_memories (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  scene text NOT NULL,
  case_id uuid REFERENCES plugin_zhimai_org_52870edbee.flow_cases(id) ON DELETE SET NULL,
  role_key text NOT NULL DEFAULT 'org',
  entity_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary text NOT NULL,
  rationale text NOT NULL DEFAULT '',
  source_revs jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX zhimai_decision_memories_company_scene_idx
  ON plugin_zhimai_org_52870edbee.decision_memories (company_id, scene, created_at DESC);

CREATE TABLE plugin_zhimai_org_52870edbee.company_events (
  seq bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX zhimai_company_events_company_seq_idx
  ON plugin_zhimai_org_52870edbee.company_events (company_id, seq);
