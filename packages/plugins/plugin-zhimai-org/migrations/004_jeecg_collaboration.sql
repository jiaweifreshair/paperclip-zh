-- One directory per company. No password, user, role, department or copied org tree.
CREATE TABLE plugin_zhimai_org_52870edbee.jeecg_directory (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  issuer text NOT NULL,
  tenant integer NOT NULL CHECK (tenant > 0),
  UNIQUE (issuer,tenant)
);

-- A rule binds existing Jeecg IDs to a persistent neuron or ganglion, never to a task title.
CREATE TABLE plugin_zhimai_org_52870edbee.collaboration_rules (
  company_id uuid NOT NULL REFERENCES plugin_zhimai_org_52870edbee.jeecg_directory(company_id) ON DELETE CASCADE,
  scene text NOT NULL,
  policy jsonb NOT NULL,
  rev integer NOT NULL DEFAULT 1,
  changed_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,scene)
);

-- FlowEngine owns drafts, handoffs, delivery and memories. This is its human routing envelope.
CREATE TABLE plugin_zhimai_org_52870edbee.collaboration_routes (
  case_id uuid PRIMARY KEY REFERENCES plugin_zhimai_org_52870edbee.flow_cases(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  scene text NOT NULL,
  created_by text NOT NULL,
  request_id uuid NOT NULL,
  participants jsonb NOT NULL,
  phase text NOT NULL CHECK (phase IN ('queued','review','decision','accepted','closed')),
  rev integer NOT NULL DEFAULT 1,
  round integer NOT NULL DEFAULT 1,
  trace jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id,created_by,request_id),
  FOREIGN KEY (company_id,scene) REFERENCES plugin_zhimai_org_52870edbee.collaboration_rules(company_id,scene)
);
CREATE INDEX zhimai_routes_by_company ON plugin_zhimai_org_52870edbee.collaboration_routes(company_id,created_at DESC);
