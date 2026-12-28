-- Merchants are scoped to a bound organization. Owners remain Jeecg directory ids.
CREATE TABLE plugin_zhimai_org_52870edbee.collaboration_merchants (
  company_id uuid NOT NULL REFERENCES plugin_zhimai_org_52870edbee.jeecg_directory(company_id) ON DELETE CASCADE,
  id uuid NOT NULL,
  name text NOT NULL,
  name_key text NOT NULL,
  owner_id text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  rev integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id,id),
  UNIQUE (company_id,name_key)
);

-- Classification may be corrected without rewriting the delivery, participants or approvals.
ALTER TABLE plugin_zhimai_org_52870edbee.collaboration_routes
  ADD COLUMN merchant_id uuid,
  ADD COLUMN classification_rev integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT zhimai_route_merchant_fk FOREIGN KEY (company_id,merchant_id)
    REFERENCES plugin_zhimai_org_52870edbee.collaboration_merchants(company_id,id);

CREATE INDEX zhimai_routes_by_merchant
  ON plugin_zhimai_org_52870edbee.collaboration_routes (company_id,merchant_id,created_at DESC);
