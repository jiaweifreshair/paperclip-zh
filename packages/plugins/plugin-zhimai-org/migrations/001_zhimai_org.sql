-- Standalone namespace for zhimai.plugin-org (derived via derivePluginDatabaseNamespace).
-- Zero modifications to Paperclip core tables.

CREATE TABLE plugin_zhimai_org_52870edbee.flow_definitions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  scene text NOT NULL,
  version text NOT NULL,
  name text NOT NULL,
  detail text NOT NULL DEFAULT '',
  spec jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  require_source boolean NOT NULL DEFAULT false,
  rev integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, scene, version)
);

CREATE INDEX zhimai_flow_definitions_company_scene_idx
  ON plugin_zhimai_org_52870edbee.flow_definitions (company_id, scene, updated_at DESC);

CREATE TABLE plugin_zhimai_org_52870edbee.flow_cases (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  definition_id uuid NOT NULL REFERENCES plugin_zhimai_org_52870edbee.flow_definitions(id) ON DELETE RESTRICT,
  scene text NOT NULL,
  definition_version text NOT NULL,
  name text NOT NULL,
  state text NOT NULL,
  next_index integer NOT NULL DEFAULT 0,
  materials jsonb NOT NULL DEFAULT '{}'::jsonb,
  step_outputs jsonb NOT NULL DEFAULT '{}'::jsonb,
  proofs jsonb NOT NULL DEFAULT '[]'::jsonb,
  reference_source_id uuid,
  reference_rev integer,
  linked_issue_id uuid REFERENCES public.issues(id) ON DELETE SET NULL,
  active_approval_id uuid,
  manual_transfer boolean NOT NULL DEFAULT false,
  delivery jsonb,
  message text NOT NULL DEFAULT '',
  rev integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX zhimai_flow_cases_company_state_idx
  ON plugin_zhimai_org_52870edbee.flow_cases (company_id, state, updated_at DESC);

CREATE TABLE plugin_zhimai_org_52870edbee.flow_steps (
  id uuid PRIMARY KEY,
  step_seq bigserial NOT NULL,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  case_id uuid NOT NULL REFERENCES plugin_zhimai_org_52870edbee.flow_cases(id) ON DELETE CASCADE,
  step_index integer NOT NULL,
  step_code text NOT NULL,
  role_key text NOT NULL,
  kind text NOT NULL,
  summary text NOT NULL,
  structured_output jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_id uuid,
  run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX zhimai_flow_steps_case_idx
  ON plugin_zhimai_org_52870edbee.flow_steps (case_id, step_seq);

CREATE TABLE plugin_zhimai_org_52870edbee.feishu_sources (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  source_key text NOT NULL,
  source_type text NOT NULL,
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  content_hash text NOT NULL DEFAULT '',
  rev integer NOT NULL DEFAULT 1,
  lease_until_ms bigint NOT NULL DEFAULT 0,
  last_verified_ms bigint NOT NULL DEFAULT 0,
  next_sync_ms bigint NOT NULL DEFAULT 0,
  backoff_attempts integer NOT NULL DEFAULT 0,
  last_error text,
  review_required boolean NOT NULL DEFAULT false,
  sync_to_wiki boolean NOT NULL DEFAULT false,
  grants jsonb NOT NULL DEFAULT '[]'::jsonb,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, source_key)
);

CREATE INDEX zhimai_feishu_sources_company_next_idx
  ON plugin_zhimai_org_52870edbee.feishu_sources (company_id, next_sync_ms);
