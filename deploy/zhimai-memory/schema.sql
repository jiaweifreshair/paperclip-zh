-- New, private assistant state only. No alterations to accounts, knowledge or tickets.
CREATE TABLE IF NOT EXISTS public.zm_personal_assistant (
  owner text PRIMARY KEY CHECK (owner ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL DEFAULT '{"memories":[],"events":[],"revision":0}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(snapshot)='object' AND jsonb_array_length(snapshot->'memories')<=50
    AND jsonb_array_length(snapshot->'events')<=100 AND pg_column_size(snapshot)<262144)
);
REVOKE ALL ON public.zm_personal_assistant FROM PUBLIC;
