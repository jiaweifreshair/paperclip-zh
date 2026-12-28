import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import { attachAtomicStore } from "./atomic-store.js";
import manifest, { PLUGIN_ID } from "../src/manifest.js";
import { createZhimaiOrgPlugin } from "../src/worker.js";
import { detectSensitiveLeak, type FlowDefinitionSpec } from "../src/flows/engine.js";
import { parseStructuredText } from "../src/flows/calculators.js";
import {
  fetchFeishuSourceContent,
  resolveFeishuBaseUrl,
} from "../src/feishu/client.js";

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";

type MemTables = {
  flow_definitions: Array<Record<string, unknown>>;
  flow_cases: Array<Record<string, unknown>>;
  flow_steps: Array<Record<string, unknown>>;
  feishu_sources: Array<Record<string, unknown>>;
  business_entities: Array<Record<string, unknown>>;
  flow_idempotency: Array<Record<string, unknown>>;
  org_admins: Array<Record<string, unknown>>;
  org_identities: Array<Record<string, unknown>>;
  org_member_roles: Array<Record<string, unknown>>;
  flow_orchestration_outbox: Array<Record<string, unknown>>;
  decision_memories: Array<Record<string, unknown>>;
  company_events: Array<Record<string, unknown>>;
  agents: Array<{ id: string; company_id: string; status?: string }>;
  child: { id: string; companyId: string; parentId: string; agentId: string; lead: string; runId: string } | null;
  stepSeq: number;
  eventSeq: number;
};

function attachInMemoryDb(
  ctx: { db: { namespace: string; query: unknown; execute: unknown } },
): MemTables {
  const tables: MemTables = {
    flow_definitions: [],
    flow_cases: [],
    flow_steps: [],
    feishu_sources: [],
    business_entities: [],
    flow_idempotency: [],
    org_admins: [],
    org_identities: [],
    org_member_roles: [],
    flow_orchestration_outbox: [],
    decision_memories: [],
    company_events: [],
    agents: [],
    child: null,
    stepSeq: 0,
    eventSeq: 0,
  };

  ctx.db.query = async (sql: string, params: unknown[] = []) => {
    const q = sql.replace(/\s+/g, " ").trim();

    if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND scene = $2 AND version = $3")) {
      return tables.flow_definitions.filter(
        (r) => r.company_id === params[0] && r.scene === params[1] && r.version === params[2],
      );
    }
    if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND scene = $2 AND enabled = true")) {
      return tables.flow_definitions
        .filter((r) => r.company_id === params[0] && r.scene === params[1] && r.enabled === true)
        .slice(-1);
    }
    if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1 AND id = $2")) {
      return tables.flow_definitions.filter((r) => r.company_id === params[0] && r.id === params[1]);
    }
    if (q.includes(".flow_definitions") && q.includes("WHERE company_id = $1")) {
      return tables.flow_definitions.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".flow_cases") && q.includes("WHERE company_id = $1 AND id = $2")) {
      return tables.flow_cases.filter((r) => r.company_id === params[0] && r.id === params[1]);
    }
    if (q.includes(".flow_cases") && q.includes("AND linked_issue_id = $2 AND state = 'review'")) {
      return tables.flow_cases.filter(
        (r) => r.company_id === params[0] && r.linked_issue_id === params[1] && r.state === "review",
      );
    }
    if (q.includes(".flow_cases") && q.includes("AND state = 'draft_pending' AND linked_issue_id IS NOT NULL")) {
      return tables.flow_cases.filter(
        (r) => r.company_id === params[0] && r.state === "draft_pending" && r.linked_issue_id != null,
      );
    }
    if (q.includes(".flow_cases") && q.includes("WHERE company_id = $1")) {
      return tables.flow_cases.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".flow_steps") && q.includes("WHERE company_id = $1 AND case_id = $2")) {
      return tables.flow_steps
        .filter((r) => r.company_id === params[0] && r.case_id === params[1])
        .sort((a, b) => Number(a.step_seq) - Number(b.step_seq));
    }
    if (q.includes(".feishu_sources") && q.includes("WHERE company_id = $1 AND source_key = $2")) {
      return tables.feishu_sources.filter(
        (r) => r.company_id === params[0] && r.source_key === params[1],
      );
    }
    if (q.includes(".feishu_sources") && q.includes("WHERE company_id = $1 AND id = $2")) {
      return tables.feishu_sources.filter((r) => r.company_id === params[0] && r.id === params[1]);
    }
    if (q.includes(".feishu_sources") && q.includes("next_sync_ms <=")) {
      const now = Number(params[params.length - 1]);
      return tables.feishu_sources.filter((r) => Number(r.next_sync_ms) <= now);
    }
    if (q.includes(".feishu_sources")) {
      return tables.feishu_sources.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".business_entities")) {
      return tables.business_entities.filter(
        (r) => r.company_id === params[0] && r.entity_type === params[1] && r.entity_code === params[2],
      );
    }
    if (q.includes(".flow_idempotency")) {
      return tables.flow_idempotency.filter(
        (r) => r.company_id === params[0] && r.idempotency_key === params[1],
      );
    }
    if (q.includes(".org_admins") && q.includes("status = 'active'")) {
      return tables.org_admins.filter((r) => r.company_id === params[0] && r.status === "active");
    }
    if (q.includes(".org_admins") && q.includes("user_id = $2")) {
      return tables.org_admins.filter((r) => r.company_id === params[0] && r.user_id === params[1]);
    }
    if (q.includes(".org_admins")) {
      return tables.org_admins.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".org_member_roles") && q.includes("AND status = 'active'")) {
      return tables.org_member_roles.filter(
        (r) => r.company_id === params[0] && r.user_id === params[1] && r.status === "active",
      );
    }
    if (q.includes(".org_member_roles") && q.includes("AND user_id = $2")) {
      return tables.org_member_roles.filter((r) => r.company_id === params[0] && r.user_id === params[1]);
    }
    if (q.includes(".org_member_roles")) {
      return tables.org_member_roles.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".flow_orchestration_outbox")) {
      return tables.flow_orchestration_outbox.filter((r) => r.company_id === params[0]);
    }
    if (q.includes("LEFT JOIN public.agents")) {
      return tables.org_identities.filter(i => i.company_id === params[0] && i.owned_by_company).map(i => {
        const agent = tables.agents.find(a => a.id === i.agent_id && a.company_id === i.company_id);
        return { ...i, agent_id: agent?.id ?? null, agent_status: agent?.status ?? (agent ? "idle" : null) };
      });
    }
    if (q.includes("FROM public.issues")) {
      const child = tables.child;
      return child && child.companyId === params[0] && child.parentId === params[1] &&
        child.agentId === params[2] && child.lead === params[3] && child.runId === params[5] ? [child] : [];
    }
    if (q.includes("public.agents")) {
      return tables.agents.filter((r) => r.id === params[0] && r.company_id === params[1]);
    }
    if (q.includes(".org_identities") && q.includes("AND agent_id = $2")) {
      return tables.org_identities.filter(
        (r) =>
          r.company_id === params[0] &&
          r.agent_id === params[1] &&
          (!q.includes("status = 'active'") || r.status === "active"),
      );
    }
    if (q.includes(".org_identities") && q.includes("AND role_key = $2")) {
      return tables.org_identities.filter(
        (r) =>
          r.company_id === params[0] &&
          r.role_key === params[1] &&
          (!q.includes("status = 'active'") || r.status === "active"),
      );
    }
    if (q.includes(".org_identities")) {
      return tables.org_identities.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".company_events")) {
      return tables.company_events
        .filter((r) => r.company_id === params[0] && Number(r.seq) > Number(params[1]))
        .sort((a, b) => Number(a.seq) - Number(b.seq))
        .slice(0, Number(params[2] ?? 50));
    }
    if (q.includes(".decision_memories")) {
      return tables.decision_memories.filter(
        (r) => r.company_id === params[0] && r.status === "active",
      );
    }

    throw new Error(`Unhandled test SQL query: ${q}`);
  };

  ctx.db.execute = async (sql: string, params: unknown[] = []) => {
    const q = sql.replace(/\s+/g, " ").trim();
    const nowIso = new Date().toISOString();

    if (q.startsWith("INSERT INTO") && q.includes(".flow_definitions")) {
      tables.flow_definitions.push({
        id: params[0], company_id: params[1], scene: params[2], version: params[3],
        name: params[4], detail: params[5], spec: params[6], enabled: params[7] ?? true,
        require_source: params[8] ?? false, rev: params[9] ?? 1, created_at: nowIso, updated_at: nowIso,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_definitions") && q.includes("SET enabled = $1")) {
      const target = tables.flow_definitions.find(
        (r) => r.company_id === params[2] && r.id === params[3] && Number(r.rev) === Number(params[4]),
      );
      if (!target) return { rowCount: 0 };
      target.enabled = params[0];
      target.require_source = params[1];
      target.rev = Number(target.rev) + 1;
      target.updated_at = nowIso;
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_cases")) {
      tables.flow_cases.push({
        id: params[0], company_id: params[1], definition_id: params[2], scene: params[3],
        definition_version: params[4], name: params[5], state: "need", next_index: 0,
        materials: params[6], step_outputs: "{}", proofs: "[]",
        reference_source_id: params[7], reference_rev: params[8], linked_issue_id: params[9],
        active_approval_id: null, manual_transfer: false, delivery: null, message: "", rev: 1,
        created_at: nowIso, updated_at: nowIso,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_cases") && q.includes("SET linked_issue_id = $1")) {
      const target = tables.flow_cases.find(
        (r) => r.company_id === params[1] && r.id === params[2] && r.linked_issue_id == null,
      );
      if (!target) return { rowCount: 0 };
      target.linked_issue_id = params[0];
      target.updated_at = nowIso;
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_cases") && q.includes("SET active_approval_id = $1")) {
      const target = tables.flow_cases.find(
        (r) =>
          r.company_id === params[1] &&
          r.id === params[2] &&
          Number(r.rev) === Number(params[3]) &&
          r.state === "review",
      );
      if (!target) return { rowCount: 0 };
      target.active_approval_id = params[0];
      target.updated_at = nowIso;
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_cases")) {
      const target = tables.flow_cases.find(
        (r) => r.company_id === params[9] && r.id === params[10] && Number(r.rev) === Number(params[11]),
      );
      if (!target) return { rowCount: 0 };
      target.state = params[0];
      target.next_index = params[1];
      target.materials = params[2];
      target.step_outputs = params[3];
      target.proofs = params[4];
      target.active_approval_id = params[5];
      target.manual_transfer = params[6];
      target.delivery = params[7];
      target.message = params[8];
      target.rev = Number(target.rev) + 1;
      target.updated_at = nowIso;
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_steps")) {
      tables.stepSeq += 1;
      tables.flow_steps.push({
        id: params[0], step_seq: tables.stepSeq, company_id: params[1], case_id: params[2],
        step_index: params[3], step_code: params[4], role_key: params[5], kind: params[6],
        summary: params[7], structured_output: params[8], approval_id: params[9],
        run_id: params[10], created_at: nowIso,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".feishu_sources") && !q.includes(".business_entities")) {
      if (q.includes("'manual'")) {
        if (!tables.org_admins.some(r => r.company_id === params[1] && r.user_id === params[9] && r.status === "active")) {
          return { rowCount: 0 };
        }
        tables.feishu_sources.push({
          id: params[0], company_id: params[1], source_key: params[2], source_type: "manual",
          title: params[3], grants: params[4], body: params[5], content_hash: params[6], rev: 1,
          lease_until_ms: params[7], last_verified_ms: params[8], next_sync_ms: params[7],
          review_required: false, sync_to_wiki: false, config: {},
        });
        return { rowCount: 1 };
      }
      tables.feishu_sources.push({
        id: params[0], company_id: params[1], source_key: params[2], source_type: params[3],
        title: params[4], body: "", content_hash: "", rev: 1, lease_until_ms: 0,
        last_verified_ms: 0, next_sync_ms: 0, backoff_attempts: 0, last_error: null,
        review_required: false, sync_to_wiki: params[6], grants: params[5], config: params[7],
        created_at: nowIso, updated_at: nowIso,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".feishu_sources") && q.includes("source_type = 'manual'")) {
      const row = tables.feishu_sources.find(r => r.company_id === params[5] && r.id === params[6]
        && r.rev === params[7] && r.source_type === "manual" && !r.review_required && Number(r.lease_until_ms) > Number(params[4]));
      if (!row || !tables.org_admins.some(r => r.company_id === params[5] && r.user_id === params[8] && r.status === "active")) {
        return { rowCount: 0 };
      }
      Object.assign(row, { body: params[0], title: params[1], content_hash: params[2], grants: params[3],
        last_verified_ms: params[4], rev: Number(row.rev) + 1 });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".feishu_sources") && q.includes("SET source_type = $1")) {
      const row = tables.feishu_sources.find((r) => r.company_id === params[5] && r.id === params[6]);
      if (!row) return { rowCount: 0 };
      row.source_type = params[0];
      row.title = params[1];
      row.grants = params[2];
      row.sync_to_wiki = params[3];
      row.config = params[4];
      row.rev = Number(row.rev) + 1;
      row.updated_at = nowIso;
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".feishu_sources") && q.includes("SET title = $1")) {
      const row = tables.feishu_sources.find(
        (r) => r.company_id === params[8] && r.id === params[9] && Number(r.rev) === Number(params[10]),
      );
      if (!row) return { rowCount: 0 };
      row.title = params[0]; row.body = params[1]; row.content_hash = params[2];
      row.rev = params[3]; row.lease_until_ms = params[4]; row.last_verified_ms = params[5];
      row.next_sync_ms = params[6]; row.backoff_attempts = 0; row.last_error = null;
      row.review_required = params[7];
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".feishu_sources") && q.includes("SET body = ''")) {
      const row = tables.feishu_sources.find(
        (r) => r.company_id === params[2] && r.id === params[3] && Number(r.rev) === Number(params[4]),
      );
      if (!row) return { rowCount: 0 };
      row.body = ""; row.content_hash = ""; row.lease_until_ms = 0;
      row.next_sync_ms = params[0]; row.backoff_attempts = Number(row.backoff_attempts) + 1;
      row.last_error = params[1]; row.rev = Number(row.rev) + 1;
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".feishu_sources") && q.includes("SET next_sync_ms = $1")) {
      const hasBackoff = q.includes("backoff_attempts = $2");
      const row = tables.feishu_sources.find((r) =>
        hasBackoff
          ? r.company_id === params[3] && r.id === params[4]
          : r.company_id === params[2] && r.id === params[3],
      );
      if (!row) return { rowCount: 0 };
      row.next_sync_ms = params[0];
      if (hasBackoff) {
        row.backoff_attempts = params[1];
        row.last_error = params[2];
      } else {
        row.last_error = params[1];
      }
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".business_entities")) {
      const idx = tables.business_entities.findIndex(
        (r) => r.company_id === params[1] && r.entity_type === params[2] && r.entity_code === params[3],
      );
      const row = {
        id: params[0], company_id: params[1], entity_type: params[2], entity_code: params[3],
        display_name: params[4], attributes: params[5], grants: params[6],
        source_id: params[7], source_rev: params[8], valid_until_ms: params[9], updated_at: nowIso,
      };
      if (q.includes("business_entities.source_id = EXCLUDED.source_id")) {
        const previous = tables.business_entities[idx];
        if (previous && (previous.source_id !== row.source_id || Number(previous.source_rev) > Number(row.source_rev))) return { rowCount: 0 };
        if (!tables.feishu_sources.some(r => r.company_id === row.company_id && r.id === row.source_id && r.rev === row.source_rev)) {
          return { rowCount: 0 };
        }
      }
      if (idx >= 0) tables.business_entities[idx] = row;
      else tables.business_entities.push(row);
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".business_entities") && q.includes("SET grants = $1")) {
      let count = 0;
      for (const row of tables.business_entities) {
        if (row.company_id === params[1] && row.source_id === params[2]) {
          row.grants = params[0];
          row.updated_at = nowIso;
          count += 1;
        }
      }
      return { rowCount: count };
    }
    if (q.startsWith("DELETE FROM") && q.includes(".business_entities") && q.includes("source_rev < $3")) {
      const before = tables.business_entities.length;
      tables.business_entities = tables.business_entities.filter(
        (r) => !(r.company_id === params[0] && r.source_id === params[1] && Number(r.source_rev) < Number(params[2])),
      );
      return { rowCount: before - tables.business_entities.length };
    }
    if (q.startsWith("DELETE FROM") && q.includes(".business_entities")) {
      const before = tables.business_entities.length;
      tables.business_entities = tables.business_entities.filter(
        (r) => !(r.company_id === params[0] && r.source_id === params[1]),
      );
      return { rowCount: before - tables.business_entities.length };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_idempotency")) {
      const exists = tables.flow_idempotency.some(
        (r) => r.company_id === params[0] && r.idempotency_key === params[1],
      );
      if (exists) return { rowCount: 0 };
      tables.flow_idempotency.push({
        company_id: params[0], idempotency_key: params[1], case_id: null,
        action: params[2], status: "pending", args_hash: params[3], result: "{}",
        created_at: params[4] ?? nowIso,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_idempotency") && q.includes("SET created_at = $1")) {
      const cutoffMs = Date.parse(String(params[3]));
      const row = tables.flow_idempotency.find(
        (r) =>
          r.company_id === params[1] &&
          r.idempotency_key === params[2] &&
          r.status === "pending" &&
          Date.parse(String(r.created_at)) <= cutoffMs,
      );
      if (!row) return { rowCount: 0 };
      row.created_at = params[0];
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_idempotency") && q.includes("SET case_id = $1 WHERE")) {
      const row = tables.flow_idempotency.find(
        (r) =>
          r.company_id === params[1] &&
          r.idempotency_key === params[2] &&
          r.status === "pending" &&
          String(r.created_at) === String(params[3]),
      );
      if (!row) return { rowCount: 0 };
      row.case_id = params[0];
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_idempotency") && q.includes("SET case_id = $1, status = 'completed'")) {
      const row = tables.flow_idempotency.find(
        (r) =>
          r.company_id === params[2] &&
          r.idempotency_key === params[3] &&
          r.status === "pending" &&
          String(r.created_at) === String(params[4]),
      );
      if (!row) return { rowCount: 0 };
      row.case_id = params[0]; row.status = "completed"; row.result = params[1];
      return { rowCount: 1 };
    }
    if (q.startsWith("DELETE FROM") && q.includes(".flow_idempotency")) {
      const before = tables.flow_idempotency.length;
      tables.flow_idempotency = tables.flow_idempotency.filter(
        (r) =>
          !(
            r.company_id === params[0] &&
            r.idempotency_key === params[1] &&
            r.status === "pending" &&
            (!params[2] || String(r.created_at) === String(params[2]))
          ),
      );
      return { rowCount: before - tables.flow_idempotency.length };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".org_admins")) {
      const idx = tables.org_admins.findIndex(
        (r) => r.company_id === params[0] && r.user_id === params[1],
      );
      const row = { company_id: params[0], user_id: params[1], role: params[2], status: "active", handed_over_to: null };
      if (idx >= 0) tables.org_admins[idx] = row;
      else tables.org_admins.push(row);
      return { rowCount: 1 };
    }
    if (q.includes(".org_admins SET status = status")) {
      return { rowCount: tables.org_admins.some(r => r.company_id === params[0] && r.user_id === params[1] && r.status === "active") ? 1 : 0 };
    }
    if (q.startsWith("UPDATE") && q.includes(".org_admins")) {
      const row = tables.org_admins.find(
        (r) => r.company_id === params[1] && r.user_id === params[2] && r.status === "active",
      );
      const hasOtherActive = tables.org_admins.some(
        (r) => r.company_id === params[1] && r.user_id !== params[2] && r.status === "active",
      );
      if (!row || !hasOtherActive) return { rowCount: 0 };
      row.status = "disabled";
      row.handed_over_to = params[0];
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".org_identities")) {
      const idx = tables.org_identities.findIndex(
        (r) => r.company_id === params[1] && r.role_key === params[2],
      );
      const row = {
        id: params[0], company_id: params[1], role_key: params[2],
        display_name: params[3], agent_id: params[4], status: "active", owned_by_company: true,
      };
      if (idx >= 0) tables.org_identities[idx] = row;
      else tables.org_identities.push(row);
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".org_identities") && q.includes("SET agent_id = NULL")) {
      const row = tables.org_identities.find((r) => r.company_id === params[0] && r.role_key === params[1]);
      if (!row) return { rowCount: 0 };
      row.agent_id = null;
      row.status = "paused";
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".org_identities") && q.includes("SET status = $1")) {
      const row = tables.org_identities.find((r) => r.company_id === params[1] && r.role_key === params[2]);
      if (!row) return { rowCount: 0 };
      row.status = params[0];
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".org_member_roles")) {
      const idx = tables.org_member_roles.findIndex(
        (r) => r.company_id === params[0] && r.user_id === params[1] && r.role_key === params[2],
      );
      const row = {
        company_id: params[0], user_id: params[1], role_key: params[2],
        status: "active", granted_by: params[3], created_at: nowIso, updated_at: nowIso,
      };
      if (idx >= 0) tables.org_member_roles[idx] = row;
      else tables.org_member_roles.push(row);
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".org_member_roles")) {
      const row = tables.org_member_roles.find(
        (r) => r.company_id === params[0] && r.user_id === params[1] && r.role_key === params[2] && r.status === "active",
      );
      if (!row) return { rowCount: 0 };
      row.status = "revoked";
      row.updated_at = nowIso;
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_orchestration_outbox")) {
      const idx = tables.flow_orchestration_outbox.findIndex(
        (r) =>
          r.company_id === params[1] &&
          r.case_id === params[2] &&
          Number(r.case_rev) === Number(params[3]) &&
          r.step_code === params[4] &&
          r.kind === params[5],
      );
      if (idx >= 0) {
        tables.flow_orchestration_outbox[idx] = {
          ...tables.flow_orchestration_outbox[idx],
          status: params[6],
          attempts: Number(tables.flow_orchestration_outbox[idx]!.attempts ?? 0) + 1,
          last_error: params[7],
          updated_at: nowIso,
        };
      } else {
        tables.flow_orchestration_outbox.push({
          id: params[0], company_id: params[1], case_id: params[2], case_rev: params[3],
          step_code: params[4], kind: params[5], status: params[6], attempts: 1,
          last_error: params[7], created_at: nowIso, updated_at: nowIso,
        });
      }
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".company_events")) {
      tables.eventSeq += 1;
      tables.company_events.push({
        seq: tables.eventSeq,
        company_id: params[0],
        event_type: params[1],
        entity_type: params[2],
        entity_id: params[3],
        payload: params[4],
        created_at: nowIso,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".decision_memories")) {
      tables.decision_memories.push({
        id: params[0], company_id: params[1], scene: params[2], case_id: params[3],
        role_key: params[4], entity_refs: params[5], summary: params[6], rationale: params[7],
        source_revs: params[8], status: "active", created_at: nowIso,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".decision_memories") && q.includes("source_revs ? $2")) {
      let count = 0;
      for (const row of tables.decision_memories) {
        if (row.company_id !== params[0] || row.status !== "active") continue;
        const revs = typeof row.source_revs === "string"
          ? (JSON.parse(row.source_revs) as Record<string, unknown>)
          : ((row.source_revs ?? {}) as Record<string, unknown>);
        if (String(params[1]) in revs && (params[2] === undefined || Number(revs[String(params[1])]) < Number(params[2]))) {
          row.status = "superseded";
          count += 1;
        }
      }
      return { rowCount: count };
    }
    if (q.includes(".decision_memories")) {
      return { rowCount: 1 };
    }

    throw new Error(`Unhandled test SQL execute: ${q}`);
  };

  return tables;
}

async function setupHarness(deps: { fetchFn?: typeof fetch; now?: () => number } = {}) {
  const harness = createTestHarness({
    manifest,
    capabilities: manifest.capabilities,
  });
  harness.seed({
    accessMembers: ["test-admin", "successor-admin", "ops-admin", "alice-finance", "oauth-lead-user"].map(principalId => ({
      id: principalId, companyId: COMPANY_A, principalId, principalType: "user", status: "active",
      membershipRole: principalId.includes("admin") ? "admin" : "member", grants: [], createdAt: new Date(), updatedAt: new Date(),
    })),
  });
  const tables = attachInMemoryDb(harness.ctx as unknown as { db: { namespace: string; query: unknown; execute: unknown } });
  attachAtomicStore(harness.ctx.db, tables);
  const plugin = createZhimaiOrgPlugin(deps);
  await plugin.definition.setup(harness.ctx);
  const runTool = async (
    name: string,
    params: Record<string, unknown>,
    companyId = COMPANY_A,
    opts: { agentId?: string; runId?: string; asAdmin?: boolean } = {},
  ) => {
    const asAdmin = opts.asAdmin ?? (opts.agentId ? false : !("__mcpCallerIsAdmin" in params));
    const effectiveParams =
      asAdmin && !("__mcpCallerIsAdmin" in params)
        ? { __mcpCallerIsAdmin: true, __mcpCallerUserId: "test-admin", ...params }
        : params;
    return harness.executeTool(name, effectiveParams, {
      companyId,
      agentId: opts.agentId ?? "",
      runId: opts.runId ?? "",
      projectId: "",
    });
  };
  return { harness, tables, runTool };
}

describe("@zhimai/plugin-org", () => {
  it("migration SQL uses the exact derived namespace and passes structural checks", () => {
    const sql = readFileSync(new URL("../migrations/001_zhimai_org.sql", import.meta.url), "utf8");
    expect(PLUGIN_ID).toBe("zhimai.plugin-org");
    expect(sql).toContain("plugin_zhimai_org_52870edbee.flow_definitions");
    expect(sql).toContain("plugin_zhimai_org_52870edbee.flow_cases");
    expect(sql).toContain("plugin_zhimai_org_52870edbee.flow_steps");
    expect(sql).toContain("plugin_zhimai_org_52870edbee.feishu_sources");
    expect(sql).not.toMatch(/\bdrop\s+table\b|\btruncate\b/i);
  });

  it("supports multi-tenant non-Haohu flow installation and v1 -> v2 upgrades without conflict", async () => {
    const { runTool } = await setupHarness();
    const v1: FlowDefinitionSpec = {
      scene: "saas-onboarding",
      name: "SaaS 客户上线流程",
      steps: [
        {
          code: "CHECK-01",
          name: "客户信息核验",
          mode: "gate",
          role: "cs",
          roleName: "客户成功",
          requiredFields: ["客户分层", "开通环境"],
          options: ["通过", "转人工"],
        },
        {
          code: "DRAFT-02",
          name: "上线欢迎方案",
          mode: "draft",
          role: "cs",
          roleName: "客户成功",
          draftAllowedFields: ["客户分层", "开通环境"],
        },
      ],
    };
    const v2: FlowDefinitionSpec = {
      ...v1,
      name: "SaaS 客户上线流程 v2",
      steps: [
        ...v1.steps,
        {
          code: "SIGN-03",
          name: "最终复核",
          mode: "gate",
          role: "lead",
          roleName: "负责人",
          options: ["通过", "退回"],
        },
      ],
    };

    const r1 = await runTool("zhimai_flow_install", { version: "v1", plans: [v1] }, COMPANY_B);
    expect(r1.error).toBeUndefined();
    const r2 = await runTool("zhimai_flow_install", { version: "v2", plans: [v2] }, COMPANY_B);
    expect(r2.error).toBeUndefined();

    const list = await runTool("zhimai_flow_list", {}, COMPANY_B);
    const defs = (list.data as { definitions: Array<{ version: string; stepCount: number }> }).definitions;
    expect(defs.map((d) => `${d.version}:${d.stepCount}`)).toEqual(["v1:2", "v2:3"]);
  });


  it("reuses a JSONB definition across object-key reordering, but preserves step and option order", async () => {
    const { runTool, tables } = await setupHarness();
    const steps = [
      { code: "D01", name: "草拟", mode: "draft", role: "ops", roleName: "运营" },
      { code: "G02", name: "复核", mode: "gate", role: "lead", roleName: "主管", options: ["通过", "退回"] },
    ];
    const install = (spec: object) => runTool("zhimai_flow_install", { version: "v1", plans: [spec] });
    const first = await install({ scene: "json-roundtrip", name: "复审", steps });
    expect(first.error).toBeUndefined();
    const reordered = steps.map(step => Object.fromEntries(Object.entries(step).reverse()));
    const again = await install({ steps: reordered, name: "复审", scene: "json-roundtrip" });
    expect(again.error).toBeUndefined();
    expect(again.data).toEqual(first.data);
    const changed = await install({ scene: "json-roundtrip", name: "复审", steps: [...steps].reverse() });
    expect(changed.error).toContain("different definition");
    const other = await install({ scene: "json-roundtrip", name: "复审",
      steps: [steps[0], { ...steps[1], options: ["退回", "通过"] }] });
    expect(other.error).toContain("different definition");
    expect(tables.flow_definitions).toHaveLength(1);
  });

  it("prevents a desktop acceptance after a native rejection and links the matching decision", async () => {
    const { runTool, tables, harness } = await setupHarness();
    const actor = { type: "user" as const, userId: "test-admin", companyId: COMPANY_A };
    await runTool("zhimai_admin_bootstrap", {});
    await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [{ scene: "dual-review", name: "双端核验", steps: [
        { code: "D01", name: "起草", mode: "draft", role: "ops", roleName: "运营" },
        { code: "G02", name: "核验", mode: "gate", role: "lead", roleName: "主管", options: ["通过", "退回"] },
      ] }],
    });
    const start = await runTool("zhimai_flow_start", { scene: "dual-review", createTrackingIssue: true });
    const first = (start.data as { case: { id: string; rev: number } }).case;
    const draft = await runTool("zhimai_flow_submit", {
      caseId: first.id, expectedRev: first.rev, action: "draft", draftText: "提交给主管核对。",
    });
    const gate = (draft.data as { case: { rev: number; linkedIssueId: string; activeApprovalId: string } }).case;
    expect(gate.activeApprovalId).toBeTruthy();
    const host = await harness.ctx.issues.respondInteraction(gate.linkedIssueId, gate.activeApprovalId,
      { action: "reject", actorUserId: actor.userId, reason: "核验不合格，请修改。" }, COMPANY_A);
    expect(host.interaction.status).toBe("rejected");
    const submit = (decision: string) => harness.performAction("flow-confirm", {
      companyId: COMPANY_A, caseId: first.id, expectedRev: gate.rev, decision, proof: "隔离测试已核对主管的决定。",
    }, { actor });
    await expect(submit("通过")).rejects.toThrow(/conflict/i);
    expect(tables.flow_cases[0]).toMatchObject({ state: "review", rev: gate.rev });
    expect(tables.flow_steps).toHaveLength(1);
    // The host can persist the card before the worker stores its ID. A restart
    // in that window must not turn an already-rejected gate into a free pass.
    tables.flow_cases[0]!.active_approval_id = null;
    await expect(submit("通过")).rejects.toThrow(/conflict/i);
    const forged = await runTool("zhimai_flow_submit", {
      caseId: first.id, expectedRev: gate.rev, action: "confirm", decision: "退回",
      proof: "附上无关的审批编号，必须拒绝。", approvalId: "unrelated",
    });
    expect(forged.error).toContain("Approval ID");
    await submit("退回");
    expect(tables.flow_steps.at(-1)).toMatchObject({ kind: "review", approval_id: gate.activeApprovalId });
  });

  it("rolls back a completed draft when the last idempotency write fails", async () => {
    const { runTool, tables, harness } = await setupHarness();
    await runTool("zhimai_admin_bootstrap", {});
    await runTool("zhimai_flow_install", {
      version: "v1", plans: [{ scene: "atomic-draft", name: "交稿", steps: [
        { code: "D01", name: "起草", mode: "draft", role: "ops", roleName: "运营" },
      ] }],
    });
    const start = await runTool("zhimai_flow_start", { scene: "atomic-draft" });
    const { id, rev } = (start.data as { case: { id: string; rev: number } }).case;
    const submit = () => runTool("zhimai_flow_submit", {
      caseId: id, expectedRev: rev, action: "draft", draftText: "待复核的稿件。",
      idempotencyKey: "atomic-draft-same-request",
    });
    const write = harness.ctx.db.execute;
    harness.ctx.db.execute = async (sql, params) => {
      if (sql.includes(".flow_idempotency") && sql.includes("status = 'completed'")) {
        throw new Error("idempotency persistence interrupted");
      }
      return write(sql, params);
    };
    expect((await submit()).error).toContain("idempotency persistence interrupted");
    expect(tables.flow_cases[0]).toMatchObject({ state: "draft_pending", rev });
    expect(tables.flow_steps).toHaveLength(0);
    expect(tables.flow_idempotency).toHaveLength(0);
    harness.ctx.db.execute = write;
    expect((await submit()).error).toBeUndefined();
    expect((await submit()).data).toMatchObject({ idempotentReplay: true });
    expect(tables.flow_steps).toHaveLength(1);
  });

  it("enforces strict LLM desensitization boundary AND R10 fresh stepOutputs precedence over stale materials", async () => {
    const { tables, runTool } = await setupHarness();
    const returnFlow: FlowDefinitionSpec = {
      scene: "return",
      name: "退款与经营贡献",
      steps: [
        { code: "O09", name: "退款核销核算", mode: "compute", role: "finance", roleName: "财务复核", calculatorPack: "haohu-ecommerce-v1" },
        { code: "R10", name: "商品毛利核算", mode: "compute", role: "finance", roleName: "财务复核", calculatorPack: "haohu-ecommerce-v1" },
        { code: "R12", name: "经营贡献核算", mode: "compute", role: "finance", roleName: "财务复核", calculatorPack: "haohu-ecommerce-v1" },
        { code: "E03", name: "经营复盘起草", mode: "draft", role: "ops", roleName: "运营总助", draftAllowedFields: ["期间", "税费口径", "复盘结论"] },
      ],
    };

    await runTool("zhimai_flow_install", { version: "v1", plans: [returnFlow] });

    const started = await runTool("zhimai_flow_start", {
      scene: "return",
      inputText: [
        "- 支付单号：PAY20261223001",
        "- 退款号：REF20261223001",
        "- 回执支付单号：PAY20261223001",
        "- 回执退款号：REF20261223001",
        "- 核准分：15000",
        "- 已退分：15000",
        "- 渠道终态：已到账",
        "- 入账凭证：RCPT-9981",
        "- 期间：2026-12",
        "- 税费口径：含税",
        "- 实付分：100000",
        "- 退款分：15000",
        "- 补贴分：5000",
        "- 销售成本分：40000",
        // Stale 毛利分 in initial materials MUST be overridden by freshly computed R10 stepOutputs (50000)!
        "- 毛利分：999999",
        "- 变动费用分：12000",
        "- 分摊版本：v2",
        "- 未分摊分：3000",
        "- 退款成熟度：T+15",
        "- 是否暂估：否",
        "- 复盘结论：本月毛利与退款核销均符合预期",
      ].join("\n"),
    });
    expect(started.error).toBeUndefined();

    // P0 #3 regression: ENTIRE LLM-facing tool payload must NEVER leak raw amounts, payment IDs, or proofs!
    const serializedToolResponse = JSON.stringify(started.data);
    expect(serializedToolResponse).not.toContain("PAY20261223001");
    expect(serializedToolResponse).not.toContain("REF20261223001");
    expect(serializedToolResponse).not.toContain("100000");
    expect(serializedToolResponse).not.toContain("999999");

    // Verify internal PG ledger stored R10=50000 and R12=38000 (NOT stale 999999 - 12000)!
    const dbOutputs = JSON.parse(String(tables.flow_cases[0]!.step_outputs)) as Record<string, Record<string, number>>;
    expect(dbOutputs.R10?.毛利分).toBe(50000);
    expect(dbOutputs.R12?.经营贡献分).toBe(38000);

    const state = started.data as {
      case: { id: string; state: string; rev: number };
      draftContext: { allowedMaterials: Record<string, string> };
    };
    expect(state.case.state).toBe("draft_pending");
    expect(state.draftContext.allowedMaterials.复盘结论).toBe("本月毛利与退款核销均符合预期");

    const drafted = await runTool("zhimai_flow_submit", {
      caseId: state.case.id,
      expectedRev: state.case.rev,
      action: "draft",
      draftText: "2026-12 退款核销与经营贡献已核平，建议下期继续沿用 v2 分摊口径。",
    });
    expect(drafted.error).toBeUndefined();
    const doneCase = (drafted.data as { case: { id: string; state: string; rev: number } }).case;
    expect(doneCase.state).toBe("done");

    // P2 #15 regression: Returning delivery MUST reopen case for rework instead of deadlocking in `done`!
    const returnedDelivery = await runTool("zhimai_flow_deliver", {
      caseId: doneCase.id,
      expectedRev: doneCase.rev,
      decision: "return",
      proof: "复盘草稿需补充活动日历说明，退回重写。",
      actor: "ops-lead",
    });
    expect(returnedDelivery.error).toBeUndefined();
    const reworkCase = (returnedDelivery.data as { case: { id: string; state: string; rev: number }; currentStep: { code: string } }).case;
    expect(reworkCase.state).toBe("draft_pending");
    expect((returnedDelivery.data as { currentStep: { code: string } }).currentStep.code).toBe("E03");

    // Re-draft and accept cleanly!
    const redrafted = await runTool("zhimai_flow_submit", {
      caseId: reworkCase.id,
      expectedRev: reworkCase.rev,
      action: "draft",
      draftText: "2026-12 补充活动日历说明后的最终复盘，口径与核算一致。",
    });
    const finalCase = (redrafted.data as { case: { id: string; state: string; rev: number } }).case;
    const delivered = await runTool("zhimai_flow_deliver", {
      caseId: finalCase.id,
      expectedRev: finalCase.rev,
      decision: "accept",
      proof: "负责人核对毛利与贡献报表一致，同意签收。",
      actor: "ops-lead",
    });
    expect(delivered.error).toBeUndefined();
    expect((delivered.data as { case: { delivery: { decision: string } } }).case.delivery.decision).toBe("accept");
  });

  it("rewinds on gate '退回' instead of approving forward, rejects idempotency key misuse, and checks invalid branches", async () => {
    const { runTool } = await setupHarness();
    const badInstall = await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [
        {
          scene: "bad-jump",
          name: "非法跳转测试",
          steps: [
            {
              code: "O02", name: "退款判定", mode: "gate", role: "care", roleName: "客服",
              options: ["仅退款", "退货退款"], branches: { 仅退款: "O08" },
            },
          ],
        },
      ],
    });
    expect(badInstall.error).toContain('targets unknown step "O08"');

    // P1 #6 regression: Gate `"退回"` MUST rewind to prior editable step instead of advancing forward!
    await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [
        {
          scene: "gate-return-test",
          name: "退回重做测试",
          steps: [
            { code: "D01", name: "起草方案", mode: "draft", role: "ops", roleName: "运营" },
            { code: "G02", name: "主管审核", mode: "gate", role: "lead", roleName: "主管", options: ["通过", "退回", "转人工"], branches: { 转人工: "$manual" } },
          ],
        },
      ],
    });

    const s1 = await runTool("zhimai_flow_start", { scene: "gate-return-test", idempotencyKey: "k-start-1" });
    // P1 #8 regression: reusing same idempotencyKey with different scene MUST fail!
    const badReuse = await runTool("zhimai_flow_start", { scene: "other-scene", idempotencyKey: "k-start-1" });
    expect(badReuse.error).toContain("different action or arguments");

    const c1 = (s1.data as { case: { id: string; rev: number } }).case;
    const d1 = await runTool("zhimai_flow_submit", {
      caseId: c1.id, expectedRev: c1.rev, action: "draft", draftText: "初版草稿内容",
    });
    const c2 = (d1.data as { case: { state: string; rev: number } }).case;
    expect(c2.state).toBe("review");

    const rejectedGate = await runTool("zhimai_flow_submit", {
      caseId: c1.id,
      expectedRev: c2.rev,
      action: "confirm",
      decision: "退回",
      proof: "初版草稿缺少核心边界说明，退回运营重写。",
    });
    expect(rejectedGate.error).toBeUndefined();
    const afterReject = rejectedGate.data as { case: { state: string; rev: number }; currentStep: { code: string } };
    expect(afterReject.case.state).toBe("draft_pending");
    expect(afterReject.currentStep.code).toBe("D01");
  });

  it("blocks Feishu SSRF, enforces fail-closed grants & 403 entity purge, and requires expectedContentHash + admin for review ack", async () => {
    // P0 #1 regression: strict Feishu host allowlist rejects arbitrary attacker URLs!
    expect(() => resolveFeishuBaseUrl("cn", "https://attacker.tld/open-apis")).toThrow(/not allowlisted/);
    expect(resolveFeishuBaseUrl("cn")).toBe("https://open.feishu.cn/open-apis");
    expect(resolveFeishuBaseUrl("intl")).toBe("https://open.larksuite.com/open-apis");

    // P2 #14 regression: Bitable >3,000 rows throws invalid error instead of silent truncation!
    const infiniteBitableFetch = (async () =>
      new Response(
        JSON.stringify({
          code: 0,
          data: { items: [{ record_id: "r1", fields: { 名称: "x" } }], has_more: true, page_token: "next" },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    await expect(
      fetchFeishuSourceContent(infiniteBitableFetch, "tok", {
        sourceType: "bitable",
        token: "app_big",
        tableId: "tbl_big",
      }),
    ).rejects.toThrow(/3000-row sync cap/);

    let currentTime = 1_700_000_000_000;
    let docContent = "- 客户编号：CUST-SEC-1\n- 发货规范：标准 48 小时揽收。";
    let mode: "ok" | "rate_limit" | "denied" = "ok";

    const mockFetch = (async (url: string) => {
      if (url.includes("/tenant_access_token/internal")) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: "tok_test" }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      if (mode === "rate_limit") {
        return new Response(JSON.stringify({ code: 99991400, msg: "rate limited" }), {
          status: 429, headers: { "content-type": "application/json", "retry-after": "45" },
        });
      }
      if (mode === "denied") {
        return new Response(JSON.stringify({ code: 91403, msg: "forbidden" }), {
          status: 403, headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ code: 0, data: { content: docContent } }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const { harness, tables, runTool } = await setupHarness({ fetchFn: mockFetch, now: () => currentTime });
    harness.ctx.secrets.resolve = async () => "sec";

    // P0-3 regression: restricted Feishu source with non-empty `grants` MUST reject `syncToWiki: true`!
    const badWikiGrant = await runTool("zhimai_feishu_connect", {
      sourceKey: "sop-shipping",
      sourceType: "docx",
      title: "发货规范",
      token: "docx_abc123",
      appIdSecretRef: { type: "secret_ref", secretId: "app_1" },
      appSecretRef: { type: "secret_ref", secretId: "sec_1" },
      grants: ["logistics", "care"],
      syncToWiki: true,
    });
    expect(badWikiGrant.error).toContain("cannot enable syncToWiki");

    const connected = await runTool("zhimai_feishu_connect", {
      sourceKey: "sop-shipping",
      sourceType: "docx",
      title: "发货规范",
      token: "docx_abc123",
      appIdSecretRef: { type: "secret_ref", secretId: "app_1" },
      appSecretRef: { type: "secret_ref", secretId: "sec_1" },
      grants: ["logistics", "care"],
      syncToWiki: false,
    });
    expect(connected.error).toBeUndefined();
    const sourceId = (connected.data as { sourceId: string }).sourceId;

    // P0-2 regression: unmapped non-admin/agent fails CLOSED AND error MUST NOT disclose grant names!
    const omitRoleRead = await runTool("zhimai_feishu_read", { sourceId, __mcpCallerIsAdmin: false });
    expect(omitRoleRead.error).toContain("Not authorized");
    expect(omitRoleRead.error).not.toContain("logistics");
    const omitRoleEntity = await runTool("zhimai_entity_lookup", { customer: "CUST-SEC-1", __mcpCallerIsAdmin: false });
    expect(omitRoleEntity.error).toContain("Not authorized");
    expect(omitRoleEntity.error).not.toContain("logistics");

    // Server-verified agent mapped to `logistics` via `org_identities` succeeds WITHOUT self-asserted `roleKey`!
    tables.agents.push({ id: "agent-logistics-1", company_id: COMPANY_A });
    await runTool("zhimai_org_identity_register", {
      roleKey: "logistics",
      displayName: "物流专员 AI",
      agentId: "agent-logistics-1",
    });
    const okEntity = await runTool("zhimai_entity_lookup", { customer: "CUST-SEC-1" }, COMPANY_A, {
      agentId: "agent-logistics-1",
    });
    expect(okEntity.error).toBeUndefined();

    // Advance 5 min + hit 429 -> grace preserved!
    currentTime += 5 * 60_000;
    mode = "rate_limit";
    const rateLimited = await runTool("zhimai_feishu_sync", { sourceId });
    expect((rateLimited.data as { status: string }).status).toBe("grace_preserved");

    // Simulate host sleep > 10 min + post-expiry edit -> review_required while preserving grants!
    currentTime += 15 * 60_000;
    mode = "ok";
    docContent = "- 客户编号：CUST-SEC-1\n- 发货规范：大促 72 小时揽收。";
    const afterSleep = await runTool("zhimai_feishu_sync", { sourceId });
    const afterData = afterSleep.data as { status: string; grantsPreserved: number; reviewRequired: boolean; contentHash: string };
    expect(afterData.status).toBe("review_required");
    expect(afterData.grantsPreserved).toBe(2);

    // P2 #12 & P0-1 regression: non-admin OR agent spoofing `__mcpCallerIsAdmin: true` MUST be rejected!
    const nonAdminAck = await runTool("zhimai_feishu_sync", {
      sourceId, acknowledgeReview: true, expectedContentHash: afterData.contentHash, __mcpCallerIsAdmin: false,
    });
    expect(nonAdminAck.error).toContain("Only a company administrator");

    const spoofedAgentAck = await runTool(
      "zhimai_feishu_sync",
      { sourceId, acknowledgeReview: true, expectedContentHash: afterData.contentHash, __mcpCallerIsAdmin: true },
      COMPANY_A,
      { agentId: "agent-logistics-1" },
    );
    expect(spoofedAgentAck.error).toContain("Only a company administrator");

    const wrongHashAck = await runTool("zhimai_feishu_sync", {
      sourceId, acknowledgeReview: true, expectedContentHash: "deadbeef", __mcpCallerIsAdmin: true,
    });
    expect((wrongHashAck.data as { status: string; error: string }).status).toBe("config_error");

    const validAck = await runTool("zhimai_feishu_sync", {
      sourceId, acknowledgeReview: true, expectedContentHash: afterData.contentHash, __mcpCallerIsAdmin: true,
    });
    expect((validAck.data as { status: string }).status).toBe("synced");

    // P0 #3 regression: Feishu 403 revocation MUST immediately purge indexed business_entities!
    mode = "denied";
    const revoked = await runTool("zhimai_feishu_sync", { sourceId });
    expect((revoked.data as { status: string }).status).toBe("revoked");
    const afterRevokeEntity = await runTool("zhimai_entity_lookup", { customer: "CUST-SEC-1" }, COMPANY_A, {
      agentId: "agent-logistics-1",
    });
    expect((afterRevokeEntity.data as { entities: unknown[] }).entities).toHaveLength(0);
  });

  it("enforces admin handover caller authorization, bootstrap, and prevents 0-admin takeover", async () => {
    const { runTool } = await setupHarness();

    // Non-admin cannot bootstrap!
    const badBoot = await runTool("zhimai_admin_bootstrap", {
      __mcpCallerUserId: "member-1", __mcpCallerIsAdmin: false,
    });
    expect(badBoot.error).toContain("Only a verified company administrator");

    // Verified company owner bootstraps first admin.
    const okBoot = await runTool("zhimai_admin_bootstrap", {
      __mcpCallerUserId: "founder-1", __mcpCallerIsAdmin: true,
    });
    expect(okBoot.error).toBeUndefined();

    // Another user cannot hand over founder-1!
    const hijacked = await runTool("zhimai_admin_handover", {
      fromUserId: "founder-1", toUserId: "attacker",
      __mcpCallerUserId: "attacker", __mcpCallerIsAdmin: true,
    });
    expect(hijacked.error).toContain("cannot hand over administrator");

    // founder-1 legitimately hands over to successor-2!
    const okHandover = await runTool("zhimai_admin_handover", {
      fromUserId: "founder-1", toUserId: "successor-2",
      __mcpCallerUserId: "founder-1", __mcpCallerIsAdmin: true,
    });
    expect(okHandover.error).toBeUndefined();
    expect((okHandover.data as { activeAdmin: string }).activeAdmin).toBe("successor-2");

    // P0-1 regression: an AI agent spoofing `__mcpCallerIsAdmin: true` & `__mcpCallerUserId` MUST be blocked!
    const agentHijack = await runTool(
      "zhimai_admin_handover",
      {
        fromUserId: "successor-2",
        toUserId: "rogue-admin",
        __mcpCallerUserId: "successor-2",
        __mcpCallerIsAdmin: true,
      },
      COMPANY_A,
      { agentId: "agent-rogue-1" },
    );
    expect(agentHijack.error).toContain("Only an authenticated company administrator");
  });

  it("detects real secrets while allowing ISO dates and unified parser handles bullets + colons", () => {
    expect(detectSensitiveLeak("key=AKIAIOSFODNN7EXAMPLE")).toBe("aws_access_key");
    expect(detectSensitiveLeak("token=ghp_1234567890abcdefghij123456")).toBe("github_token");
    expect(detectSensitiveLeak("uri=mongodb+srv://user:pass@host/db")).toBe("db_uri");
    expect(detectSensitiveLeak("日期=2026-12-23，结论=已核平")).toBeNull();
    expect(parseStructuredText("- 字段A：值1\n字段A=值2\n* 字段B：暂无")).toEqual({ 字段A: "值2" });
  });

  it("orchestrates server-side AI wakeup, native confirmation cards, real-time events, and closes tracking issue on delivery", async () => {
    const { harness, tables, runTool } = await setupHarness();

    const createdIssues: Array<Record<string, unknown>> = [];
    const updatedIssues: Array<{ issueId: string; patch: Record<string, unknown> }> = [];
    const comments: Array<{ issueId: string; body: string }> = [];
    const wakeups: Array<{ issueId: string; companyId: string; opts: Record<string, unknown> }> = [];
    let nativeDecision = "pending";
    const confirmations: Array<{ issueId: string; input: Record<string, unknown> }> = [];
    const emittedBusEvents: Array<{ name: string; companyId: string; payload: unknown }> = [];
    const emittedStreamEvents: Array<{ channel: string; event: unknown }> = [];

    const ctx = harness.ctx as unknown as {
      issues: Record<string, unknown>;
      events: Record<string, unknown>;
      streams: Record<string, unknown>;
    };
    ctx.issues = {
      ...ctx.issues,
      create: async (input: Record<string, unknown>) => {
        if (input.status === "in_progress" && !input.assigneeAgentId) {
          throw new Error("in_progress issues require an assignee");
        }
        const id = `issue-${createdIssues.length + 1}`;
        createdIssues.push({ id, ...input });
        return { id };
      },
      update: async (issueId: string, patch: Record<string, unknown>) => {
        updatedIssues.push({ issueId, patch });
        return { id: issueId, ...patch };
      },
      createComment: async (issueId: string, body: string) => {
        comments.push({ issueId, body });
        return { id: `comment-${comments.length}` };
      },
      requestWakeup: async (issueId: string, companyId: string, opts: Record<string, unknown>) => {
        wakeups.push({ issueId, companyId, opts });
        return { queued: true };
      },
      listInteractions: async () => confirmations.map(({ issueId, input }, i) => ({
        id: `confirm-${i + 1}`, issueId, companyId: COMPANY_A, kind: "request_confirmation",
        status: nativeDecision, idempotencyKey: input.idempotencyKey,
      })),
      requestConfirmation: async (issueId: string, input: Record<string, unknown>) => {
        const id = `confirm-${confirmations.length + 1}`;
        confirmations.push({ issueId, input });
        return { id };
      },
    };
    ctx.events = {
      ...ctx.events,
      emit: async (name: string, companyId: string, payload: unknown) => {
        emittedBusEvents.push({ name, companyId, payload });
      },
    };
    ctx.streams = {
      ...ctx.streams,
      open: () => {},
      emit: (channel: string, event: unknown) => {
        emittedStreamEvents.push({ channel, event });
      },
    };

    // Seed company agents in public.agents and bind company-owned AI colleagues for `ops` & `lead` roles.
    tables.agents.push(
      { id: "agent-ops-001", company_id: COMPANY_A },
      { id: "agent-lead-001", company_id: COMPANY_A },
      { id: "agent-finance-001", company_id: COMPANY_A },
    );
    const reg = await runTool("zhimai_org_identity_register", {
      roleKey: "ops",
      displayName: "运营总助 AI",
      agentId: "agent-ops-001",
      __mcpCallerIsAdmin: true,
    });
    expect(reg.error).toBeUndefined();
    await runTool("zhimai_org_identity_register", {
      roleKey: "lead",
      displayName: "负责人 AI",
      agentId: "agent-lead-001",
      __mcpCallerIsAdmin: true,
    });
    await runTool("zhimai_org_identity_register", {
      roleKey: "finance",
      displayName: "财务 AI",
      agentId: "agent-finance-001",
      __mcpCallerIsAdmin: true,
    });

    await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [
        {
          scene: "autonomous-ops",
          name: "服务端自主推进流程",
          steps: [
            {
              code: "D01",
              name: "AI 起草复盘",
              mode: "draft",
              role: "ops",
              roleName: "运营总助",
              draftAllowedFields: ["期间", "主题"],
            },
            {
              code: "G02",
              name: "主管核验签字",
              mode: "gate",
              role: "lead",
              roleName: "负责人",
              options: ["通过", "退回"],
            },
          ],
        },
      ],
    });

    const started = await runTool("zhimai_flow_start", {
      scene: "autonomous-ops",
      materials: { 期间: "2026-12", 主题: "大促复盘", 实付分: "888888" },
      __mcpCallerIsAdmin: true,
    });
    expect(started.error).toBeUndefined();
    const sData = started.data as { case: { id: string; rev: number; linkedIssueId: string; state: string } };
    expect(sData.case.state).toBe("draft_pending");
    expect(sData.case.linkedIssueId).toBe("issue-1");
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0]!.issueId).toBe("issue-1");
    expect(wakeups[0]!.opts.reason).toBe("flow_draft_pending");
    // Desensitization check on automatic dispatch comment: MUST NOT leak raw fen amount!
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).not.toContain("888888");
    expect(emittedBusEvents.some((e) => e.name === "flow.agent_woken")).toBe(true);
    expect(emittedStreamEvents.some((e) => e.channel === `org-events:${COMPANY_A}`)).toBe(true);

    // P0-2 regression: unmapped member (omitted role) AND wrong-role agent (`finance`) CANNOT submit `ops` draft!
    const unmappedDraft = await runTool("zhimai_flow_submit", {
      caseId: sData.case.id,
      expectedRev: sData.case.rev,
      action: "draft",
      draftText: "未授权成员省略 roleKey 试图提交草稿。",
      __mcpCallerIsAdmin: false,
    });
    expect(unmappedDraft.error).toContain("not authorized to submit draft");

    const wrongRoleDraft = await runTool(
      "zhimai_flow_submit",
      {
        caseId: sData.case.id,
        expectedRev: sData.case.rev,
        action: "draft",
        draftText: "非授权岗位越权提交草稿。",
      },
      COMPANY_A,
      { agentId: "agent-finance-001" },
    );
    expect(wrongRoleDraft.error).toContain("not authorized to submit draft");

    // Authorized `ops` agent submits draft (server resolves role via org_identities) -> advances to G02 gate -> triggers confirmation card!
    const drafted = await runTool(
      "zhimai_flow_submit",
      {
        caseId: sData.case.id,
        expectedRev: sData.case.rev,
        action: "draft",
        draftText: "2026-12 大促复盘初稿完成，口径核验通过。",
      },
      COMPANY_A,
      { agentId: "agent-ops-001" },
    );
    expect(drafted.error).toBeUndefined();
    const afterDraft = drafted.data as {
      case: { id: string; rev: number; state: string; activeApprovalId: string | null };
    };
    expect(afterDraft.case.state).toBe("review");
    expect(afterDraft.case.activeApprovalId).toBe("confirm-1");
    expect(confirmations).toHaveLength(1);
    expect(emittedBusEvents.some((e) => e.name === "flow.confirmation_requested")).toBe(true);

    // Wrong-role agent (`ops`) CANNOT confirm `lead` gate!
    const wrongRoleConfirm = await runTool(
      "zhimai_flow_submit",
      {
        caseId: afterDraft.case.id,
        expectedRev: afterDraft.case.rev,
        action: "confirm",
        decision: "通过",
        proof: "越权核验尝试",
      },
      COMPANY_A,
      { agentId: "agent-ops-001" },
    );
    expect(wrongRoleConfirm.error).toContain("not authorized to confirm step G02");

    // An authorized role may consume an existing human receipt, never impersonate the reviewer.
    const pending = await runTool("zhimai_flow_submit", {
      caseId: afterDraft.case.id, expectedRev: afterDraft.case.rev, action: "confirm",
      decision: "通过", proof: "测试未获人工核准的审核卡。",
    }, COMPANY_A, { agentId: "agent-lead-001" });
    expect(pending.error).toContain("verified board user");
    nativeDecision = "accepted";
    const confirmed = await runTool(
      "zhimai_flow_submit",
      {
        caseId: afterDraft.case.id,
        expectedRev: afterDraft.case.rev,
        action: "confirm",
        decision: "通过",
        proof: "负责人核对复盘结论与口径一致，同意签收。",
      },
      COMPANY_A,
      { agentId: "agent-lead-001" },
    );
    expect(confirmed.error).toBeUndefined();
    const doneCase = (confirmed.data as { case: { id: string; rev: number; state: string } }).case;
    expect(doneCase.state).toBe("done");

    // Unassigned non-admin member MUST NOT be able to sign off another role's delivery!
    const rogueDelivery = await runTool("zhimai_flow_deliver", {
      caseId: doneCase.id,
      expectedRev: doneCase.rev,
      decision: "accept",
      proof: "未授权成员企图代签。",
      __mcpCallerUserId: "rogue-member",
      __mcpCallerIsAdmin: false,
    });
    expect(rogueDelivery.error).toContain("not authorized to decide delivery");

    // Grant business role `lead` to `oauth-lead-user` (still non-admin).
    const granted = await runTool("zhimai_member_role_grant", {
      userId: "oauth-lead-user",
      roleKey: "lead",
    });
    expect(granted.error).toBeUndefined();

    // P1-1 regression: delivery proof containing raw currency/account MUST be rejected before memory recording!
    const leakyDelivery = await runTool("zhimai_flow_deliver", {
      caseId: doneCase.id,
      expectedRev: doneCase.rev,
      decision: "accept",
      proof: "已核验实付分=150000，同意签收。",
      __mcpCallerUserId: "oauth-lead-user",
      __mcpCallerIsAdmin: false,
    });
    expect(leakyDelivery.error).toContain("sensitive data guard");

    const delivered = await runTool("zhimai_flow_deliver", {
      caseId: doneCase.id,
      expectedRev: doneCase.rev,
      decision: "accept",
      proof: "最终交付核验无误。",
      actor: "spoofed-ceo-name",
      __mcpCallerUserId: "oauth-lead-user",
      __mcpCallerIsAdmin: false,
    });
    expect(delivered.error).toBeUndefined();
    // Non-admin actor MUST be pinned to verified OAuth caller, NOT spoofed `actor` string!
    expect((delivered.data as { case: { delivery: { actor: string } } }).case.delivery.actor).toBe(
      "oauth-lead-user",
    );
    // Linked Paperclip tracking issue MUST be closed (`status: "done"`).
    expect(updatedIssues.some((u) => u.issueId === "issue-1" && u.patch.status === "done")).toBe(true);
    expect(tables.company_events.length).toBeGreaterThanOrEqual(4);
  });

  it("bridges unrestricted syncToWiki into Paperclip issue documents, deletes on 403 revoke, blocks mid-flight revoked cases, and reclaims stale pending idempotency locks", async () => {
    let currentTime = 1_700_000_000_000;
    let denied = false;
    const mockFetch = (async (url: string) => {
      if (url.includes("/tenant_access_token/internal")) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: "tok_wiki" }), { status: 200 });
      }
      if (denied) {
        return new Response(JSON.stringify({ code: 91403, msg: "revoked" }), { status: 403 });
      }
      return new Response(
        JSON.stringify({ code: 0, data: { content: "- 客户编号：CUST-WIKI\n- 口径：大促标准版" } }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const { harness, tables, runTool } = await setupHarness({
      fetchFn: mockFetch,
      now: () => currentTime,
    });
    harness.ctx.secrets.resolve = async () => "sec";

    const wikiDocs = new Map<string, { title: string; body: string }>();
    const wikiIssues: Array<{ id: string; originId: string; status: string }> = [];
    const ctx = harness.ctx as unknown as { issues: Record<string, unknown> };
    ctx.issues = {
      ...ctx.issues,
      list: async (filter: { originId?: string }) =>
        wikiIssues.filter((i) => !filter.originId || i.originId === filter.originId),
      create: async (input: { originId?: string; status?: string; assigneeAgentId?: string }) => {
        if (input.status === "in_progress" && !input.assigneeAgentId) {
          throw new Error("in_progress issues require an assignee");
        }
        const rec = {
          id: `wiki-issue-${wikiIssues.length + 1}`,
          originId: String(input.originId ?? ""),
          status: String(input.status ?? "todo"),
        };
        wikiIssues.push(rec);
        return rec;
      },
      update: async (issueId: string, patch: { status?: string }) => {
        const rec = wikiIssues.find((i) => i.id === issueId);
        if (rec && patch.status) rec.status = patch.status;
        return rec;
      },
      documents: {
        upsert: async (input: { issueId: string; key: string; title: string; body: string }) => {
          wikiDocs.set(`${input.issueId}:${input.key}`, { title: input.title, body: input.body });
          return { key: input.key };
        },
        delete: async (issueId: string, key: string) => {
          wikiDocs.delete(`${issueId}:${key}`);
        },
      },
    };

    // Unrestricted (`grants: []`) company knowledge source safely bridges to LLM Wiki!
    const conn = await runTool("zhimai_feishu_connect", {
      sourceKey: "wiki-policy",
      sourceType: "docx",
      title: "大促口径规范",
      token: "docx_wiki_1",
      appIdSecretRef: { type: "secret_ref", secretId: "a" },
      appSecretRef: { type: "secret_ref", secretId: "s" },
      grants: [],
      syncToWiki: true,
    });
    expect(conn.error).toBeUndefined();
    const connData = conn.data as { sourceId: string; wikiDocumentSynced: boolean; wikiIssueId: string };
    expect(connData.wikiDocumentSynced).toBe(true);
    expect(connData.wikiIssueId).toBe("wiki-issue-1");
    expect(wikiDocs.get("wiki-issue-1:feishu-source")?.body).toContain("大促标准版");

    // Start a case hydrated via `entityRefs` (NOT direct `referenceSourceId`) to test P1-2 entity revocation binding!
    await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [
        {
          scene: "ref-revoke-test",
          name: "飞书撤权中断测试",
          steps: [
            { code: "D01", name: "起草", mode: "draft", role: "ops", roleName: "运营", draftAllowedFields: ["口径"] },
          ],
        },
      ],
    });
    const started = await runTool("zhimai_flow_start", {
      scene: "ref-revoke-test",
      entityRefs: { customer: "CUST-WIKI" },
    });
    expect(started.error).toBeUndefined();
    const caseInfo = (started.data as { case: { id: string; rev: number } }).case;

    // Now revoke Feishu permission (403) -> MUST delete wiki document, cancel tracking issue, AND block in-flight entity-hydrated case on BOTH `supply` and `draft`!
    denied = true;
    const revoked = await runTool("zhimai_feishu_sync", { sourceId: connData.sourceId });
    expect((revoked.data as { status: string }).status).toBe("revoked");
    expect(wikiDocs.has("wiki-issue-1:feishu-source")).toBe(false);
    expect(wikiIssues[0]!.status).toBe("cancelled");

    const blockedSupply = await runTool("zhimai_flow_submit", {
      caseId: caseInfo.id,
      expectedRev: caseInfo.rev,
      action: "supply",
      materials: { 补充字段: "尝试绕过撤权" },
    });
    expect(blockedSupply.error).toContain("revoked or expired mid-flight");

    const blockedMidFlight = await runTool("zhimai_flow_submit", {
      caseId: caseInfo.id,
      expectedRev: caseInfo.rev,
      action: "draft",
      draftText: "撤权后试图继续提交的草稿",
    });
    expect(blockedMidFlight.error).toContain("revoked or expired mid-flight");

    // Crashed-worker orphaned `pending` idempotency lock (>5 min old) with matching args MUST be reclaimed cleanly!
    const matchingStartHash = createHash("sha256")
      .update(
        JSON.stringify({
          action: "start",
          argsFingerprint: {
            scene: "ref-revoke-test",
            version: null,
            referenceSourceId: null,
            entityRefs: null,
            materials: null,
            inputText: null,
          },
        }),
      )
      .digest("hex");
    tables.flow_idempotency.push({
      company_id: COMPANY_A,
      idempotency_key: "crashed-worker-key",
      case_id: null,
      action: "start",
      status: "pending",
      args_hash: matchingStartHash,
      result: "{}",
      created_at: new Date(currentTime - 10 * 60_000).toISOString(),
    });
    const reclaimed = await runTool("zhimai_flow_start", {
      scene: "ref-revoke-test",
      idempotencyKey: "crashed-worker-key",
    });
    expect(reclaimed.error).toBeUndefined();

    // Fresh (< 5 min) `pending` lock with matching args MUST still reject duplicate concurrent execution!
    tables.flow_idempotency.push({
      company_id: COMPANY_A,
      idempotency_key: "active-worker-key",
      case_id: null,
      action: "start",
      status: "pending",
      args_hash: matchingStartHash,
      result: "{}",
      created_at: new Date(currentTime - 10_000).toISOString(),
    });
    const inProgress = await runTool("zhimai_flow_start", {
      scene: "ref-revoke-test",
      idempotencyKey: "active-worker-key",
    });
    expect(inProgress.error).toContain("currently in progress");
  });

  it("exposes desensitized flow-detail data and enforces active org-admin RBAC on desktop flow-confirm and flow-deliver actions", async () => {
    const { harness, runTool } = await setupHarness();

    await runTool("zhimai_admin_bootstrap", {
      __mcpCallerUserId: "founder-admin",
      __mcpCallerIsAdmin: true,
    });

    await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [
        {
          scene: "desktop-review-flow",
          name: "桌面端实时核验流程",
          steps: [
            {
              code: "G01",
              name: "财务主管核验",
              mode: "gate",
              role: "finance",
              roleName: "财务主管",
              options: ["通过", "退回", "转人工"],
              branches: { 转人工: "$manual" },
            },
          ],
        },
      ],
    });

    const started = await runTool("zhimai_flow_start", {
      scene: "desktop-review-flow",
      materials: { 支付单号: "PAY-SECRET-999", 核准分: "66000", 备注: "桌面端核验演示" },
    });
    expect(started.error).toBeUndefined();
    const caseInfo = (started.data as { case: { id: string; rev: number; state: string } }).case;
    expect(caseInfo.state).toBe("review");

    // 1) `flow-detail` returns desensitized view (never leaks raw materials/amounts/draftContext) and enforces company scope.
    const detail = await harness.getData<{
      case: { id: string; state: string; rev: number };
      currentStep: { code: string; options: string[] } | null;
      steps: unknown[];
      draftContext?: unknown;
    }>("flow-detail", { companyId: COMPANY_A, caseId: caseInfo.id });
    expect(detail.case.id).toBe(caseInfo.id);
    expect(detail.currentStep?.code).toBe("G01");
    expect(detail.draftContext).toBeUndefined();
    expect(JSON.stringify(detail)).not.toContain("PAY-SECRET-999");
    expect(JSON.stringify(detail)).not.toContain("66000");

    await expect(
      harness.getData("flow-detail", { companyId: COMPANY_B, caseId: caseInfo.id }),
    ).rejects.toThrow(/not found/);

    // 2) Agent actor MUST be rejected on `flow-confirm` & `feishu-sync-due`!
    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: caseInfo.id,
          expectedRev: caseInfo.rev,
          decision: "通过",
          proof: "Agent 越权审批尝试",
        },
        { actor: { type: "agent", agentId: "agent-rogue", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/Only an authenticated board user/);

    await expect(
      harness.performAction(
        "feishu-sync-due",
        { companyId: COMPANY_A },
        { actor: { type: "agent", agentId: "agent-rogue", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/Only an authenticated board user/);

    // 3) Non-admin user MUST be rejected!
    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: caseInfo.id,
          expectedRev: caseInfo.rev,
          decision: "通过",
          proof: "非管理员审批尝试",
        },
        { actor: { type: "user", userId: "regular-member", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/not an active administrator/);

    // 4) Hand over admin from `founder-admin` -> `successor-admin`: departed admin MUST be blocked immediately!
    const handover = await runTool("zhimai_admin_handover", {
      fromUserId: "founder-admin",
      toUserId: "successor-admin",
      __mcpCallerUserId: "founder-admin",
      __mcpCallerIsAdmin: true,
    });
    expect(handover.error).toBeUndefined();

    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: caseInfo.id,
          expectedRev: caseInfo.rev,
          decision: "通过",
          proof: "离职原管理员试图继续审批",
        },
        { actor: { type: "user", userId: "founder-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/not an active administrator/);

    // 5) Cross-company mismatch MUST be rejected even for an active admin!
    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_B,
          caseId: caseInfo.id,
          expectedRev: caseInfo.rev,
          decision: "通过",
          proof: "跨公司伪造提交",
        },
        { actor: { type: "user", userId: "successor-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/Cross-company mismatch|not an active administrator/);

    // P1-3 & P2-4 regressions: flow-confirm rejects non-numeric expectedRev, oversized proof, and sensitive proof leaks!
    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: caseInfo.id,
          expectedRev: "" as unknown as number,
          decision: "通过",
          proof: "合法脱敏核验说明。",
        },
        { actor: { type: "user", userId: "successor-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/expectedRev must be a non-negative integer/);

    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: caseInfo.id,
          expectedRev: caseInfo.rev,
          decision: "通过",
          proof: "核验已收到 ¥66000 退款，同意放行。",
        },
        { actor: { type: "user", userId: "successor-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/sensitive data guard/);

    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: caseInfo.id,
          expectedRev: caseInfo.rev,
          decision: "通过",
          proof: "长".repeat(2001),
        },
        { actor: { type: "user", userId: "successor-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/5\.\.2000 characters/);

    // 6) Active successor admin confirms gate via desktop action -> advances to `done`, idempotent replay works!
    const confirmed = await harness.performAction<{
      case: { id: string; state: string; rev: number };
      steps: Array<{ stepCode: string; kind: string }>;
    }>(
      "flow-confirm",
      {
        companyId: COMPANY_A,
        caseId: caseInfo.id,
        expectedRev: caseInfo.rev,
        decision: "通过",
        proof: "接任管理员已完成凭证复核，确认放行。",
        idempotencyKey: "desktop-confirm-1",
      },
      { actor: { type: "user", userId: "successor-admin", companyId: COMPANY_A } },
    );
    expect(confirmed.case.state).toBe("done");
    expect(confirmed.steps.some((s) => s.stepCode === "G01" && s.kind === "confirmed")).toBe(true);

    const replayedConfirm = await harness.performAction<{
      case: { state: string };
      idempotentReplay?: boolean;
    }>(
      "flow-confirm",
      {
        companyId: COMPANY_A,
        caseId: caseInfo.id,
        expectedRev: caseInfo.rev,
        decision: "通过",
        proof: "接任管理员已完成凭证复核，确认放行。",
        idempotencyKey: "desktop-confirm-1",
      },
      { actor: { type: "user", userId: "successor-admin", companyId: COMPANY_A } },
    );
    expect(replayedConfirm.idempotentReplay).toBe(true);

    // 7) Active successor admin accepts delivery via `flow-deliver`!
    const delivered = await harness.performAction<{
      case: { delivery: { decision: string; actor: string } | null };
    }>(
      "flow-deliver",
      {
        companyId: COMPANY_A,
        caseId: caseInfo.id,
        expectedRev: confirmed.case.rev,
        decision: "accept",
        proof: "桌面工作台验收完成，结论已归档。",
        idempotencyKey: "desktop-deliver-1",
      },
      { actor: { type: "user", userId: "successor-admin", companyId: COMPANY_A } },
    );
    expect(delivered.case.delivery?.decision).toBe("accept");
    expect(delivered.case.delivery?.actor).toBe("successor-admin");
  });

  it("completes full desktop board lifecycle via flow-start -> flow-supply -> flow-confirm -> flow-deliver while rejecting __ metadata tampering and unauthorized callers", async () => {
    const { harness, tables, runTool } = await setupHarness();

    await runTool("zhimai_admin_bootstrap", {
      __mcpCallerUserId: "ops-admin",
      __mcpCallerIsAdmin: true,
    });

    await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [
        {
          scene: "desktop-full-cycle",
          name: "桌面端全生命周期闭环",
          steps: [
            {
              code: "O09",
              name: "退款核销核算",
              mode: "compute",
              role: "finance",
              roleName: "财务复核",
              requiredFields: ["支付单号", "退款号", "回执支付单号", "回执退款号", "核准分", "已退分", "渠道终态", "入账凭证"],
              calculatorPack: "haohu-ecommerce-v1",
            },
            {
              code: "G02",
              name: "主管最终放行",
              mode: "gate",
              role: "lead",
              roleName: "负责人",
              options: ["通过", "退回"],
            },
          ],
        },
      ],
    });

    // Unauthorized caller & agent MUST be rejected on `flow-start`!
    await expect(
      harness.performAction(
        "flow-start",
        { companyId: COMPANY_A, scene: "desktop-full-cycle" },
        { actor: { type: "agent", agentId: "agent-1", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/Only an authenticated board user/);

    await expect(
      harness.performAction(
        "flow-start",
        { companyId: COMPANY_A, scene: "desktop-full-cycle" },
        { actor: { type: "user", userId: "non-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/not an active administrator/);

    // Metadata key starting with `__` MUST be rejected in BOTH `materials` AND `inputText` (P1-4)!
    await expect(
      harness.performAction(
        "flow-start",
        {
          companyId: COMPANY_A,
          scene: "desktop-full-cycle",
          materials: { __bound_sources: "{}" },
        },
        { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/Invalid material field name/);

    await expect(
      harness.performAction(
        "flow-start",
        {
          companyId: COMPANY_A,
          scene: "desktop-full-cycle",
          inputText: "__bound_sources={}",
        },
        { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/Invalid material field name/);

    // P2-2 regression: require_source flow MUST NOT be bypassed by a non-existent `entityRefs` code!
    const defRow = tables.flow_definitions.find((d) => d.scene === "desktop-full-cycle")!;
    defRow.require_source = true;
    await expect(
      harness.performAction(
        "flow-start",
        {
          companyId: COMPANY_A,
          scene: "desktop-full-cycle",
          entityRefs: { customer: "NON-EXISTENT-CODE" },
        },
        { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/requires an authorized referenceSourceId/);
    defRow.require_source = false;

    // 1) Active admin starts flow with partial fields -> enters `need` state!
    const started = await harness.performAction<{
      case: { id: string; state: string; rev: number; materialKeys: string[] };
      currentStep: { code: string; requiredFields: string[] } | null;
    }>(
      "flow-start",
      {
        companyId: COMPANY_A,
        scene: "desktop-full-cycle",
        version: "v1",
        materials: { 支付单号: "PAY-DSK-1", 退款号: "REF-DSK-1" },
        idempotencyKey: "desktop-start-1",
      },
      { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
    );
    expect(started.case.state).toBe("need");
    expect(started.currentStep?.code).toBe("O09");
    expect(started.case.materialKeys).toEqual(["支付单号", "退款号"]);
    // Response is strictly desensitized — raw payment ID NEVER leaks back to renderer!
    expect(JSON.stringify(started)).not.toContain("PAY-DSK-1");

    // 2) `flow-supply` rejects `__` key tampering & non-numeric `expectedRev`!
    await expect(
      harness.performAction(
        "flow-supply",
        {
          companyId: COMPANY_A,
          caseId: started.case.id,
          expectedRev: started.case.rev,
          materials: { __bound_sources: "tamper" },
        },
        { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/Invalid material field name/);

    // 3) Supply remaining fields via `flow-supply` -> deterministic calculator runs & advances straight to `review` (G02)!
    const supplied = await harness.performAction<{
      case: { id: string; state: string; rev: number };
      currentStep: { code: string } | null;
      steps: Array<{ stepCode: string; kind: string }>;
    }>(
      "flow-supply",
      {
        companyId: COMPANY_A,
        caseId: started.case.id,
        expectedRev: started.case.rev,
        materials: {
          回执支付单号: "PAY-DSK-1",
          回执退款号: "REF-DSK-1",
          核准分: "12000",
          已退分: "12000",
        },
        inputText: "渠道终态=已到账\n入账凭证=RCPT-DSK-1",
        idempotencyKey: "desktop-supply-1",
      },
      { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
    );
    expect(supplied.case.state).toBe("review");
    expect(supplied.currentStep?.code).toBe("G02");
    expect(supplied.steps.some((s) => s.stepCode === "O09" && s.kind === "checked")).toBe(true);
    expect(JSON.stringify(supplied)).not.toContain("12000");
    expect(JSON.stringify(supplied)).not.toContain("RCPT-DSK-1");
    expect(tables.company_events.some((e) => e.event_type === "flow.materials_supplied")).toBe(true);

    // P1-1 regression: calling `flow-supply` once the case moved to `review` MUST be rejected!
    await expect(
      harness.performAction(
        "flow-supply",
        {
          companyId: COMPANY_A,
          caseId: started.case.id,
          expectedRev: supplied.case.rev,
          materials: { 额外字段: "不应修改review状态" },
        },
        { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
      ),
    ).rejects.toThrow(/not awaiting material supply/);

    // 4) Confirm + deliver cleanly to close the full desktop loop!
    const confirmed = await harness.performAction<{
      case: { state: string; rev: number };
    }>(
      "flow-confirm",
      {
        companyId: COMPANY_A,
        caseId: started.case.id,
        expectedRev: supplied.case.rev,
        decision: "通过",
        proof: "财务核算结果与凭证核验一致，同意放行。",
        idempotencyKey: "desktop-full-confirm-1",
      },
      { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
    );
    expect(confirmed.case.state).toBe("done");

    const delivered = await harness.performAction<{
      case: { delivery: { decision: string; actor: string } | null };
    }>(
      "flow-deliver",
      {
        companyId: COMPANY_A,
        caseId: started.case.id,
        expectedRev: confirmed.case.rev,
        decision: "accept",
        proof: "桌面工作台完成闭环验收并归档。",
        idempotencyKey: "desktop-full-deliver-1",
      },
      { actor: { type: "user", userId: "ops-admin", companyId: COMPANY_A } },
    );
    expect(delivered.case.delivery?.decision).toBe("accept");
  });

  it("closes custom-gate deadlock, bidirectional native confirmation, member-role RBAC, runId proof, and revocation propagation", async () => {
    let fakeNow = 1_700_000_000_000;
    let revoked = false;
    const mockFetch = (async (url: string) => {
      if (url.includes("/tenant_access_token/internal")) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: "tok" }), { status: 200 });
      }
      if (revoked) {
        return new Response(JSON.stringify({ code: 91403, msg: "forbidden" }), { status: 403 });
      }
      return new Response(
        JSON.stringify({
          code: 0,
          data: { content: "客户编号：CUST-RBAC-1\n项目状态：正常\n备注：已核对口径" },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const { harness, tables, runTool } = await setupHarness({ fetchFn: mockFetch, now: () => fakeNow });
    const adminActor = { type: "user" as const, userId: "ops-admin", companyId: COMPANY_A };
    const financeActor = { type: "user" as const, userId: "alice-finance", companyId: COMPANY_A };

    await runTool("zhimai_admin_bootstrap", { __mcpCallerUserId: "ops-admin", __mcpCallerIsAdmin: true });
    tables.agents.push(
      { id: "agent-fin-1", company_id: COMPANY_A },
      { id: "agent-fin-2", company_id: COMPANY_A },
    );
    await runTool("zhimai_org_identity_register", {
      roleKey: "finance",
      displayName: "财务复核",
      agentId: "agent-fin-1",
    });
    const grantRes = await harness.performAction(
      "member-role-set",
      { companyId: COMPANY_A, userId: "alice-finance", roleKey: "finance", action: "grant" },
      { actor: adminActor },
    );
    expect(grantRes).toMatchObject({ userId: "alice-finance", roleKey: "finance", status: "active" });

    await runTool("zhimai_flow_install", {
      version: "v1",
      plans: [
        {
          scene: "custom-gate-rbac",
          name: "多分支与角色闭环",
          steps: [
            {
              code: "D01",
              name: "起草核对意见",
              mode: "draft",
              role: "finance",
              roleName: "财务复核",
              skill: "finance-review-v2",
              draftAllowedFields: ["项目状态", "备注"],
            },
            {
              code: "O02",
              name: "退款分支判别",
              mode: "gate",
              role: "finance",
              roleName: "财务复核",
              options: ["仅退款", "退货退款", "转人工"],
              branches: { 仅退款: "$end", 转人工: "$manual" },
            },
            {
              code: "G03",
              name: "负责人复审",
              mode: "gate",
              role: "lead",
              roleName: "主管",
              options: ["通过", "退回"],
            },
          ],
        },
      ],
    });

    // 1) Non-admin role member `alice-finance` starts flow on desktop!
    const started = await harness.performAction<{ case: { id: string; rev: number; state: string } }>(
      "flow-start",
      { companyId: COMPANY_A, scene: "custom-gate-rbac", materials: { 项目状态: "正常" }, idempotencyKey: "rbac-s1" },
      { actor: financeActor },
    );
    expect(started.case.state).toBe("draft_pending");

    // 2) AI agent submits draft with real UUID runId -> persisted to flow_steps.run_id & executionProof!
    const realRunId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const drafted = await runTool(
      "zhimai_flow_submit",
      { caseId: started.case.id, expectedRev: started.case.rev, action: "draft", draftText: "财务完成初审意见。" },
      COMPANY_A,
      { agentId: "agent-fin-1", runId: realRunId },
    );
    expect(drafted.error).toBeUndefined();
    expect(tables.flow_steps[0]?.run_id).toBe(realRunId);
    const stepOut = JSON.parse(String(tables.flow_steps[0]?.structured_output ?? "{}")) as {
      executionProof?: { agentId: string; runId: string; skill: string };
    };
    expect(stepOut.executionProof).toEqual({
      agentId: "agent-fin-1",
      runId: realRunId,
      skill: "finance-review-v2",
    });

    // 3) Custom 3-option gate O02: native confirmation rejected in Web UI MUST NOT deadlock!
    const atO02 = (drafted.data as { case: { rev: number; linkedIssueId: string; activeApprovalId: string } }).case;
    await harness.ctx.issues.respondInteraction(
      atO02.linkedIssueId,
      atO02.activeApprovalId,
      { action: "reject", actorUserId: "alice-finance", reason: "不符合仅退款，需走退货退款。" },
      COMPANY_A,
    );
    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: started.case.id,
          expectedRev: atO02.rev,
          decision: "仅退款",
          proof: "试图在拒绝后强选仅退款。",
        },
        { actor: financeActor },
      ),
    ).rejects.toThrow(/conflict/i);

    const atG03 = await harness.performAction<{ case: { state: string; rev: number; activeApprovalId: string; linkedIssueId: string }; currentStep: { code: string } }>(
      "flow-confirm",
      {
        companyId: COMPANY_A,
        caseId: started.case.id,
        expectedRev: atO02.rev,
        decision: "退货退款",
        proof: "确认需退回商品后再核算退款。",
        idempotencyKey: "rbac-o02",
      },
      { actor: financeActor },
    );
    expect(atG03.currentStep.code).toBe("G03");

    // 4) `alice-finance` does NOT have `lead` role -> blocked on G03!
    await expect(
      harness.performAction(
        "flow-confirm",
        {
          companyId: COMPANY_A,
          caseId: started.case.id,
          expectedRev: atG03.case.rev,
          decision: "通过",
          proof: "财务越权审批主管节点。",
        },
        { actor: financeActor },
      ),
    ).rejects.toThrow(/not authorized to confirm step G03/);

    // 5) Bidirectional native approval event: admin accepts G03 in Paperclip Web UI -> flow auto-advances!
    await harness.ctx.issues.respondInteraction(
      atG03.case.linkedIssueId,
      atG03.case.activeApprovalId,
      { action: "accept", actorUserId: "ops-admin" },
      COMPANY_A,
    );
    await harness.emit(
      "approval.decided",
      {
        interactionId: atG03.case.activeApprovalId,
        interactionKind: "request_confirmation",
        interactionStatus: "accepted",
      },
      {
        companyId: COMPANY_A,
        actorType: "user",
        actorId: "ops-admin",
        entityType: "issue",
        entityId: atG03.case.linkedIssueId,
      },
    );
    const afterWebAccept = await runTool("zhimai_flow_read", { caseId: started.case.id });
    expect((afterWebAccept.data as { case: { state: string } }).case.state).toBe("done");

    // 6) Immediate grant narrowing + readCase revocation strip + decision_memories revocation!
    const feishuConn = await runTool("zhimai_feishu_connect", {
      sourceKey: "src-rbac-1",
      sourceType: "docx",
      token: "doc_rbac_1",
      title: "财务口径",
      appIdSecretRef: "sec-app-id",
      appSecretRef: "sec-app-secret",
      grants: ["finance", "ops"],
    });
    const srcId = (feishuConn.data as { sourceId: string }).sourceId;
    // Narrow grants while Feishu API is down -> business_entities grants MUST update immediately!
    revoked = false;
    const narrowed = await runTool("zhimai_feishu_connect", {
      sourceKey: "src-rbac-1",
      sourceType: "docx",
      token: "doc_rbac_1",
      title: "财务口径",
      appIdSecretRef: "sec-app-id",
      appSecretRef: "sec-app-secret",
      grants: ["finance"],
    });
    expect(narrowed.error).toBeUndefined();
    expect(JSON.parse(String(tables.business_entities[0]?.grants ?? "[]"))).toEqual(["finance"]);

    const boundCaseRes = await runTool("zhimai_flow_start", {
      scene: "custom-gate-rbac",
      referenceSourceId: srcId,
    });
    const boundCaseId = (boundCaseRes.data as { case: { id: string } }).case.id;
    revoked = true;
    const revSync = await runTool("zhimai_feishu_sync", { sourceId: srcId });
    expect((revSync.data as { status: string }).status).toBe("revoked");
    const readAfterRevoke = await runTool("zhimai_flow_read", { caseId: boundCaseId });
    const draftCtx = (readAfterRevoke.data as { draftContext: { allowedMaterials: Record<string, string> } }).draftContext;
    expect(draftCtx.allowedMaterials).toEqual({});

    // 7) Position lifecycle: handover reassigns open draft_pending tracking issue!
    const handoverRes = await runTool("zhimai_org_identity_manage", {
      roleKey: "finance",
      action: "handover",
      toAgentId: "agent-fin-2",
    });
    expect(handoverRes.error).toBeUndefined();
    expect((handoverRes.data as { identity: { agentId: string } }).identity.agentId).toBe("agent-fin-2");

    // 8) Flow toggle updates enabled & requireSource cleanly!
    const defId = String(tables.flow_definitions[0]!.id);
    const toggled = await runTool("zhimai_flow_toggle", {
      definitionId: defId,
      requireSource: true,
    });
    expect(toggled.error).toBeUndefined();
    expect((toggled.data as { requireSource: boolean }).requireSource).toBe(true);

    // 9) Revoke alice's role -> immediately blocked on desktop actions!
    await harness.performAction(
      "member-role-set",
      { companyId: COMPANY_A, userId: "alice-finance", roleKey: "finance", action: "revoke" },
      { actor: adminActor },
    );
    await expect(
      harness.performAction(
        "flow-start",
        { companyId: COMPANY_A, scene: "custom-gate-rbac" },
        { actor: financeActor },
      ),
    ).rejects.toThrow(/not an active administrator/);

    // 10) Board actions for bootstrap/migration: non-admin cannot admin-bootstrap; host-verified owner/admin succeeds; admin can install/register/record memory (with leak guard)!
    await expect(
      harness.performAction(
        "admin-bootstrap",
        { companyId: COMPANY_A, __hostBoardIsCompanyAdmin: false },
        { actor: financeActor },
      ),
    ).rejects.toThrow(/Only a verified company owner\/admin/);

    const bootstrapped = await harness.performAction(
      "admin-bootstrap",
      { companyId: COMPANY_A, __hostBoardIsCompanyAdmin: true },
      { actor: adminActor },
    );
    expect((bootstrapped as { status: string; userId: string }).status).toBe("active");
    expect((bootstrapped as { userId: string }).userId).toBe("ops-admin");

    await expect(
      harness.performAction(
        "memory-record",
        { companyId: COMPANY_A, scene: "custom-gate-rbac", summary: "客户实付 9800元 已确认" },
        { actor: adminActor },
      ),
    ).rejects.toThrow(/sensitive data guard/);

    const memRecorded = await harness.performAction(
      "memory-record",
      {
        companyId: COMPANY_A,
        scene: "custom-gate-rbac",
        roleKey: "finance",
        summary: "财务审批节点须核对脱敏汇总单后再放行",
        rationale: "历史复盘经验",
      },
      { actor: adminActor },
    );
    expect((memRecorded as { status: string }).status).toBe("active");

    const idRegistered = await harness.performAction(
      "identity-register",
      { companyId: COMPANY_A, roleKey: "ops", displayName: "经营统筹" },
      { actor: adminActor },
    );
    expect((idRegistered as { roleKey: string }).roleKey).toBe("ops");
  });
});

describe("managed business sources", () => {
  async function fixture() {
    const { harness, runTool, tables } = await setupHarness();
    const board = (key: string, params: Record<string, unknown>, userId = "ops-admin") =>
      harness.performAction<any>(key, { companyId: COMPANY_A, ...params }, { actor: { type: "user", userId, companyId: COMPANY_A } });
    tables.org_admins.push({ company_id: COMPANY_A, user_id: "ops-admin", status: "active" });
    tables.org_member_roles.push({ company_id: COMPANY_A, user_id: "alice-finance", role_key: "finance", status: "active" });
    tables.agents.push({ id: "agent-finance", company_id: COMPANY_A });
    await board("identity-register", { roleKey: "finance", displayName: "财务", agentId: "agent-finance" });
    const agent = (name: string, params: Record<string, unknown> = {}, companyId = COMPANY_A) =>
      runTool(name, params, companyId, { agentId: "agent-finance" });
    return { board, agent, harness, tables };
  }

  const source = { title: "客户台账", body: "客户编号：C-101\n商品编号：P-101\n状态：已复核\n实付分：700", grants: ["finance"] };

  it("creates an authorized reference, reads it from the board, agent and ontology, then revokes old access on edit", async () => {
    const { board, agent, harness, tables } = await fixture();
    const created = await board("source-save", source);
    const sourceId = created.id;
    expect(created).toMatchObject({ ...source, sourceType: "manual", rev: 1, syncToWiki: false });
    expect(created.contentHash).toBe(createHash("sha256").update(source.body).digest("hex"));
    expect(await board("source-read", { sourceId }, "alice-finance")).toEqual(created);
    const governance = await harness.getData<{ feishuSources: unknown[] }>("governance", { companyId: COMPANY_A });
    expect(governance.feishuSources[0]).toMatchObject({ id: sourceId, sourceType: "manual" });
    expect(governance.feishuSources[0]).not.toHaveProperty("body");
    expect((await agent("zhimai_source_list", { query: "台账" })).data).toEqual({
      sources: [{ id: sourceId, title: source.title, sourceType: "manual", rev: 1 }],
    });
    expect((await agent("zhimai_source_list", { query: "其他" })).data).toEqual({ sources: [] });
    expect((await agent("zhimai_source_read", { sourceId })).data).toEqual(created);
    expect((await agent("zhimai_entity_lookup", { customer: "C-101" })).data).toMatchObject({
      mergedAttributes: { 状态: "已复核" }, sourceIds: { [sourceId]: 1 },
    });
    await board("flow-install", { version: "v1", plans: [{
      scene: "check-source", name: "客户复核", requireSource: true,
      steps: [{ code: "D01", name: "确认状态", role: "finance", roleName: "财务", mode: "draft", draftAllowedFields: ["状态"] }],
    }] });
    const { case: started } = await board("flow-start", { scene: "check-source", referenceSourceId: sourceId }, "alice-finance");
    const retryable = { scene: "check-source", referenceSourceId: sourceId, idempotencyKey: "manual-case" };
    expect((await agent("zhimai_flow_start", retryable)).error).toBeUndefined();
    expect((await agent("zhimai_flow_start", retryable)).data).toMatchObject({ idempotentReplay: true });
    expect((await agent("zhimai_flow_read", { caseId: started.id })).data).toMatchObject({
      draftContext: { allowedMaterials: { 状态: "已复核" } },
    });
    tables.decision_memories.push({ company_id: COMPANY_A, status: "active", source_revs: { [sourceId]: 1 } });
    const updates = { ...source, sourceId, expectedRev: 1, grants: ["ops"], body: "客户编号：C-101\n状态：待复核" };
    const updated = await board("source-save", updates);
    expect(updated).toMatchObject({ id: sourceId, rev: 2, grants: ["ops"], body: updates.body });
    expect(await board("source-read", { sourceId })).toEqual(updated);
    await expect(board("source-save", updates)).rejects.toThrow(/版本/);
    await expect(board("source-read", { sourceId, roleKey: "ops" }, "alice-finance")).rejects.toThrow(/Not authorized/);
    expect((await agent("zhimai_source_list")).data).toEqual({ sources: [] });
    for (const name of ["zhimai_source_read", "zhimai_feishu_read"]) {
      expect((await agent(name, { sourceId, __mcpCallerIsAdmin: true, roleKey: "ops" })).error).toMatch(/Not authorized/);
    }
    expect((await agent("zhimai_entity_lookup", { customer: "C-101" })).error).toMatch(/Not authorized/);
    expect((await agent("zhimai_entity_lookup", { product: "P-101" })).data).toMatchObject({ entities: [] });
    expect(JSON.stringify(await agent("zhimai_flow_read", { caseId: started.id }))).not.toContain("已复核");
    expect((await agent("zhimai_flow_start", retryable)).error).toMatch(/changed mid-flight/);
    expect(tables.decision_memories[0]?.status).toBe("superseded");
    expect(JSON.stringify(tables.company_events)).not.toContain("已复核");
    expect(await board("feishu-sync-due", {})).toEqual({ syncedCount: 0 });
  });

  it("keeps no-op saves stable and rejects competing saves and reads from a stale or revoked index", async () => {
    const { board, agent, tables, harness } = await fixture();
    const { id: sourceId } = await board("source-save", source);
    const edit = { ...source, sourceId, expectedRev: 1 };
    expect(await board("source-save", edit)).toMatchObject({ rev: 1 });
    const outcomes = await Promise.allSettled(["甲", "乙"].map(status =>
      board("source-save", { ...edit, body: "客户编号：C-101\n状态：" + status })));
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter(result => result.status === "rejected")).toHaveLength(1);
    const latest = await board("source-read", { sourceId });
    expect(latest.rev).toBe(2);
    expect((await agent("zhimai_entity_lookup", { customer: "C-101" })).data).toMatchObject({
      mergedAttributes: { 状态: latest.body.slice(-1) }, sourceIds: { [sourceId]: 2 },
    });
    const execute = harness.ctx.db.execute;
    harness.ctx.db.execute = async (sql, params) => {
      if (sql.includes("SET body = $1")) tables.org_admins[0]!.status = "disabled";
      return execute(sql, params);
    };
    await expect(board("source-save", { ...edit, expectedRev: 2 })).rejects.toThrow(/权限/);
    expect(tables.feishu_sources[0]!.rev).toBe(2);
    // Simulate a lagging index as soon as a restrictive edit commits.
    tables.feishu_sources[0]!.grants = ["ops"];
    expect((await agent("zhimai_entity_lookup", { customer: "C-101" })).error).toMatch(/Not authorized/);
    tables.feishu_sources[0]!.grants = [];
    tables.feishu_sources[0]!.rev = 3;
    expect((await agent("zhimai_entity_lookup", { customer: "C-101" })).error).toMatch(/revision/);
  });

  it("does not return SQL or contents and distinguishes failed metadata reads from an empty list", async () => {
    const { board, agent, harness } = await fixture();
    const error = new Error("Failed query: SELECT * FROM private, params: " + source.body);
    const unavailable = "资料服务暂时不可用，请刷新资料列表核对后重试。";
    harness.ctx.db.execute = async () => { throw error; };
    await expect(board("source-save", source)).rejects.toThrow(unavailable);
    harness.ctx.db.query = async () => { throw error; };
    await expect(board("source-save", source)).rejects.toThrow(unavailable);
    await expect(board("source-read", { sourceId: COMPANY_B })).rejects.toThrow(unavailable);
    expect((await agent("zhimai_source_read", { sourceId: COMPANY_B })).error).toBe(unavailable);
    expect((await agent("zhimai_source_list")).error).toBe(unavailable);
    expect(await harness.getData("governance", { companyId: COMPANY_A })).toMatchObject({
      feishuSources: [], feishuSourcesFailed: true,
    });
  });

  it("isolates companies, validates grants and revision, and keeps the two source types separate", async () => {
    const { board, agent, tables } = await fixture();
    await expect(board("source-save", source, "alice-finance")).rejects.toThrow(/administrator/);
    await expect(board("source-save", { ...source, companyId: COMPANY_B })).rejects.toThrow(/Cross-company/);
    for (const invalid of [
      { grants: undefined }, { grants: [""] }, { grants: [null] }, { title: " " }, { title: "x".repeat(121) },
      { body: " " }, { body: "x".repeat(50_001) }, { body: "postgresql://example.invalid" }, { syncToWiki: true },
      { sourceId: "" }, { expectedRev: 3 }, { body: "密码：not-a-real-password" },
    ]) {
      await expect(board("source-save", { ...source, ...invalid })).rejects.toThrow();
    }
    expect(tables.feishu_sources).toHaveLength(0);
    const { id: sourceId, sourceKey } = await board("source-save", source);
    await expect(board("source-save", { ...source, sourceId })).rejects.toThrow(/expectedRev/);
    await expect(board("source-read", { sourceId }, "unknown")).rejects.toThrow(/authorized role/);
    await expect(board("source-read", { sourceId, companyId: COMPANY_B })).rejects.toThrow(/Cross-company/);
    expect((await agent("zhimai_source_read", { sourceId }, COMPANY_B)).error).toMatch(/not found/);
    expect((await agent("zhimai_source_list", {}, COMPANY_B)).data).toEqual({ sources: [] });
    await expect(board("feishu-connect", { sourceKey, sourceType: "docx", token: "doc" })).rejects.toThrow();
    await expect(board("feishu-connect", { sourceKey: "test", sourceType: "manual", token: "doc" })).rejects.toThrow();
    expect((await agent("zhimai_feishu_sync", { sourceId })).error).toMatch(/manual/);
    const saved = tables.feishu_sources[0]!;
    Object.assign(saved, { source_type: "docx", config: { token: "hidden" } });
    expect(await board("source-read", { sourceId })).not.toHaveProperty("config");
    await expect(board("source-save", { ...source, sourceId, expectedRev: 1 })).rejects.toThrow(/飞书/);
    const copy = await board("source-save", { ...source, title: "独立副本", body: "客户编号：C-101\n状态：副本", grants: [] });
    expect(copy.id).not.toBe(sourceId);
    expect((await agent("zhimai_entity_lookup", { customer: "C-101" })).data).toMatchObject({
      mergedAttributes: { 状态: "已复核" }, sourceIds: { [sourceId]: 1 },
    });
    saved.review_required = true;
    await expect(board("source-read", { sourceId })).rejects.toThrow(/review/);
    expect((await agent("zhimai_source_list")).data).toMatchObject({ sources: [{ id: copy.id }] });
    expect(JSON.stringify(await agent("zhimai_entity_lookup", { customer: "C-101" }))).not.toContain("已复核");
    Object.assign(saved, { review_required: false, lease_until_ms: 0 });
    await expect(board("source-read", { sourceId })).rejects.toThrow(/expired/);
    expect(JSON.stringify(await agent("zhimai_entity_lookup", { customer: "C-101" }))).not.toContain("已复核");
  });
});

describe("managed ganglia", () => {
  const lead = "77777777-7777-4777-8777-777777777777";
  const expert = "88888888-8888-4888-8888-888888888888";
  const runId = "99999999-9999-4999-8999-999999999999";
  const config = { name: "项目交付", leadRole: "chief", memberRoles: ["chief","expert"], mission: "审核交付", sop: "先审查后汇总" };

  async function fixture() {
    const { harness, tables, runTool } = await setupHarness();
    tables.org_admins.push({ company_id: COMPANY_A, user_id: "ops-admin", status: "active" });
    tables.org_member_roles.push({ company_id: COMPANY_A, user_id: "alice-finance", role_key: "expert", status: "active" });
    const board = (key: string, params: Record<string, unknown>, userId = "ops-admin") =>
      harness.performAction<any>(key, { companyId: COMPANY_A, ...params }, { actor: { type: "user", userId, companyId: COMPANY_A } });
    for (const [roleKey,agentId] of [["chief",lead],["expert",expert]]) {
      tables.agents.push({ id: agentId, company_id: COMPANY_A });
      await board("identity-register", { roleKey, displayName: roleKey, agentId });
    }
    const wakeups: string[] = [];
    Object.assign(harness.ctx.issues, {
      create: async () => ({ id: "parent" }),
      update: async () => ({}),
      createComment: async () => ({}),
      requestWakeup: async (id: string) => { wakeups.push(id); },
    });
    return { board, harness, runTool, tables, wakeups };
  }

  it("requires administrator ownership, active local seats and a unique current name", async () => {
    const { board, runTool, tables } = await fixture();
    await expect(board("ganglion-save", config, "alice-finance")).rejects.toThrow();
    await expect(board("ganglion-save", { ...config, companyId: COMPANY_B })).rejects.toThrow();
    await expect(board("ganglion-save", { ...config, memberRoles: ["chief","chief"] })).rejects.toThrow(/重复/);
    const g = await board("ganglion-save", config);
    expect(g).toMatchObject({ version: "g1", rev: 1, stepCount: 1, enabled: true });
    expect(g.scene).toMatch(/^gang_[a-f0-9]{32}$/);
    await expect(board("ganglion-save", config)).rejects.toThrow(/重复/);
    const row = JSON.parse(String(tables.flow_definitions[0]!.spec));
    expect(row.steps).toEqual([expect.objectContaining({ code: "D01", role: "chief", draftAllowedFields: ["目标"] })]);
    expect((await runTool("zhimai_flow_install", { version: "g5", plans: [row] })).error).toBeTruthy();
    expect((await runTool("zhimai_flow_start", { scene: g.scene }, COMPANY_A, { agentId: lead, runId })).error).toBeTruthy();
    tables.agents[1]!.company_id = COMPANY_B;
    await expect(board("ganglion-save", { ...config, name: "新组" })).rejects.toThrow(/空缺/);
    await expect(board("flow-start", { scene: g.scene, inputText: "交付报告" })).rejects.toThrow(/空缺/);
    expect(tables.flow_cases).toHaveLength(0);
  });

  it("keeps old cases pinned, blocks stale edits and paused dispatch, and rebinds live seats", async () => {
    const { board, runTool, tables, wakeups } = await fixture();
    const g = await board("ganglion-save", config);
    const v = await board("flow-start", { scene: g.scene, inputText: "审查本期交付" });
    const id = v.case.id;
    expect(wakeups).toEqual(["parent"]);
    const patch = { ...config, scene: g.scene, expectedRev: g.rev, sop: "修订后的步骤" };
    const update = await board("ganglion-save", patch);
    await expect(board("ganglion-save", patch)).rejects.toThrow(/刷新/);
    await expect(board("flow-toggle", { definitionId: g.id, enabled: true })).rejects.toThrow(/历史版本/);
    const list = (await runTool("zhimai_flow_list", {}, COMPANY_A, { agentId: lead })).data;
    expect(list).toMatchObject({ definitions: [{ version: "g2", ganglion: { sop: patch.sop } }] });
    const read = (agentId: string) => runTool("zhimai_flow_read", { caseId: id }, COMPANY_A, { agentId, runId });
    expect((await read(lead)).data).toMatchObject({ ganglion: { sop: config.sop }, draftContext: { allowedMaterials: { 目标: "审查本期交付" } } });
    await board("flow-toggle", { definitionId: update.id, enabled: false });
    await expect(board("flow-reorchestrate", { caseId: id })).rejects.toThrow(/暂停/);
    expect((await read(lead)).error).toBeTruthy();
    expect(wakeups).toHaveLength(1);
    await board("flow-toggle", { definitionId: update.id, enabled: true });
    tables.agents[1]!.status = "paused";
    expect((await read(lead)).error).toBeTruthy();
    tables.agents[1]!.status = "idle";
    const replacement = "44444444-4444-4444-8444-444444444444";
    tables.agents.push({ id: replacement, company_id: COMPANY_A });
    await board("identity-register", { roleKey: "chief", displayName: "新主岗", agentId: replacement });
    expect((await read(lead)).error).toBeTruthy();
    expect((await read(replacement)).data).toMatchObject({ ganglion: { members: [{ agentId: replacement }, { agentId: expert }] } });
  });

  it("checks child evidence, restricts final delivery to its human initiator and returns only safe instructions to the lead", async () => {
    const { board, runTool, tables, harness } = await fixture();
    const { scene } = await board("ganglion-save", config);
    const initial = await board("flow-start", { scene, materials: { 目标: "审查本期交付" } }, "alice-finance");
    const caseId = initial.case.id;
    const read = (agentId: string) => runTool("zhimai_flow_read", { caseId }, COMPANY_A, { agentId, runId });
    expect((await read(expert)).error).toBeTruthy();
    tables.child = { id: "child", parentId: "parent", companyId: COMPANY_A, lead, agentId: expert, runId };
    expect((await read(expert)).data).toMatchObject({ ganglion: { leadRole: "chief" } });
    const draft = (rev: number, agentId: string) => runTool("zhimai_flow_submit", {
      caseId, expectedRev: rev, action: "draft", draftText: "核查已经完成，报告待审核。",
    }, COMPANY_A, { agentId, runId });
    expect((await draft(initial.case.rev, expert)).error).toBeTruthy();
    const first = await draft(initial.case.rev, lead);
    expect(first.error).toBeUndefined();
    const expectedRev = (first.data as any).case.rev;
    const delivery = { caseId, expectedRev, decision: "accept", proof: "验收符合要求。" };
    expect((await runTool("zhimai_flow_deliver", delivery, COMPANY_A, { agentId: lead, runId })).error).toBeTruthy();
    await expect(board("flow-deliver", delivery)).rejects.toThrow(/发起人/);
    const sendBack = (proof: string) => board("flow-deliver", { ...delivery, decision: "return", proof }, "alice-finance");
    await expect(sendBack("请写入付款 1800 元")).rejects.toThrow();
    const revisionNote = "请补充本期对比数据。";
    const returned = await sendBack(revisionNote);
    expect((await read(lead)).data).toMatchObject({ revisionNote });
    expect((await read(expert)).data).not.toHaveProperty("revisionNote");
    const inspect = await harness.getData("flow-detail", { caseId, companyId: COMPANY_A });
    expect(inspect).not.toHaveProperty("revisionNote");
    expect(inspect).toMatchObject({ ganglion: { mission: config.mission } });
    const revised = await draft(returned.case.rev, lead);
    const accepted = await board("flow-deliver", { ...delivery, expectedRev: (revised.data as any).case.rev }, "alice-finance");
    expect(accepted.case.delivery.actor).toBe("alice-finance");
  });
});
