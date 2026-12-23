-- Revocable external pages. Text, titles, URLs and ACLs stay in the source library.
CREATE TABLE IF NOT EXISTS plugin_llm_wiki_8f50da974f.zhimai_pages (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  page_key text NOT NULL,
  revision integer NOT NULL,
  keywords jsonb NOT NULL,
  entities jsonb NOT NULL,
  expiry bigint NOT NULL,
  PRIMARY KEY (company_id, page_key)
);
CREATE INDEX IF NOT EXISTS zhimai_keywords_idx ON plugin_llm_wiki_8f50da974f.zhimai_pages USING gin (keywords);
CREATE INDEX IF NOT EXISTS zhimai_entities_idx ON plugin_llm_wiki_8f50da974f.zhimai_pages USING gin (entities);
