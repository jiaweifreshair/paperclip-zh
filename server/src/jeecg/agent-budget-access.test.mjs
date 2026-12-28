import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isAgentBudgetWrite } from "./agent-budget-access.mjs";

test("directory budget writes stay on the current company's monthly agent policies", async () => {
  const company = randomUUID();
  const id = randomUUID();
  const path = "/api/companies/" + company + "/budgets/policies";
  const body = { scopeType: "agent", scopeId: id };
  const sql = async (query, tenant, scope) => {
    assert.match(query.join("?"), /company_id=/);
    assert.equal(tenant, company);
    return scope === id ? [{ id }] : [];
  };
  const check = (patch) => isAgentBudgetWrite(sql, company, { method: "POST", path, body, ...patch });
  assert.equal(await check({}), true);
  for (const patch of [
    { path: path.replace(company, randomUUID()) }, { method: "PATCH" },
    { body: { ...body, scopeType: "company" } }, { body: { ...body, scopeId: randomUUID() } },
    { body: { ...body, windowKind: "lifetime" } }, { body: { ...body, metric: "tokens" } },
    { path: path.replace("budgets/policies", "secrets") },
  ]) assert.equal(await check(patch), false);
  const resolve = path.replace("budgets/policies", "budget-incidents/" + id + "/resolve");
  assert.equal(await check({ path: resolve }), true);
  assert.equal(await check({ path: resolve.replace(id, randomUUID()) }), false);
});
