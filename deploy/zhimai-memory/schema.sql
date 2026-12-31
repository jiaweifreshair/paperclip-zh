-- New, private assistant state only. No alterations to accounts, knowledge or tickets.
CREATE TABLE IF NOT EXISTS public.zm_personal_assistant (
  owner text PRIMARY KEY CHECK (owner ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL DEFAULT '{"memories":[],"events":[],"revision":0}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(snapshot)='object' AND jsonb_array_length(snapshot->'memories')<=50
    AND jsonb_array_length(snapshot->'events')<=100 AND pg_column_size(snapshot)<262144)
);
REVOKE ALL ON public.zm_personal_assistant FROM PUBLIC;

-- Owner is the verified issuer/tenant/company/member principal. No conversation
-- content or free-form tool output is persisted in this audit ledger.
CREATE TABLE IF NOT EXISTS public.zm_assistant_event (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  owner text NOT NULL REFERENCES public.zm_personal_assistant(owner) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  kind text NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details)='object' AND pg_column_size(details)<1024),
  PRIMARY KEY(owner,event_id)
);
CREATE INDEX IF NOT EXISTS zm_assistant_event_owner_seq ON public.zm_assistant_event(owner,seq);
CREATE INDEX IF NOT EXISTS zm_assistant_event_retired ON public.zm_assistant_event(owner,(details->>'memoryId')) WHERE kind='forget';
ALTER TABLE public.zm_assistant_event DROP CONSTRAINT IF EXISTS zm_assistant_event_kind_check;
ALTER TABLE public.zm_assistant_event ADD CONSTRAINT zm_assistant_event_kind_check
  CHECK (kind IN ('profile','plan','remember','forget','saveTask','setTask','removeTask','dispatch','skill.selected','tool.started','tool.verified','tool.failed','tool.uncertain'));
REVOKE ALL ON public.zm_assistant_event FROM PUBLIC;

-- Execution claim prevents duplicate MCP writes. A started or uncertain claim
-- is an obligation to reconcile, not authorization to repeat it.
CREATE TABLE IF NOT EXISTS public.zm_assistant_execution (
  owner text NOT NULL REFERENCES public.zm_personal_assistant(owner) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  skill_id text NOT NULL,
  skill_version text NOT NULL,
  tool text NOT NULL,
  status text NOT NULL CHECK (status IN ('started','verified','failed','uncertain')),
  receipt jsonb CHECK (receipt IS NULL OR pg_column_size(receipt)<1024),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner,run_id)
);
REVOKE ALL ON public.zm_assistant_execution FROM PUBLIC;
