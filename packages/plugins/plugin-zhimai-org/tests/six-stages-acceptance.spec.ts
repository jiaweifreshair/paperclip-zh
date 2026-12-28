import { describe, expect, it } from "vitest";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import { attachAtomicStore } from "./atomic-store.js";
import manifest from "../src/manifest.js";
import { FlowEngine, type FlowDefinitionSpec } from "../src/flows/engine.js";
import { FeishuSyncService } from "../src/feishu/sync.js";
import { OrgGovernanceService } from "../src/org/governance.js";
import { BusinessEntityStore } from "../src/entities/store.js";
import { DecisionMemoryStore } from "../src/memory/decisions.js";
import { CompanyEventStream } from "../src/events/stream.js";
import { acceptancePack } from "./acceptance-pack.js";

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";

type FullStore = {
  flow_definitions: Array<Record<string, unknown>>;
  flow_cases: Array<Record<string, unknown>>;
  flow_steps: Array<Record<string, unknown>>;
  feishu_sources: Array<Record<string, unknown>>;
  org_admins: Array<Record<string, unknown>>;
  org_identities: Array<Record<string, unknown>>;
  flow_idempotency: Array<Record<string, unknown>>;
  business_entities: Array<Record<string, unknown>>;
  decision_memories: Array<Record<string, unknown>>;
  company_events: Array<Record<string, unknown>>;
  eventSeq: number;
  stepSeq: number;
};

function createFullStore(): FullStore {
  return {
    flow_definitions: [],
    flow_cases: [],
    flow_steps: [],
    feishu_sources: [],
    org_admins: [],
    org_identities: [],
    flow_idempotency: [],
    business_entities: [],
    decision_memories: [],
    company_events: [],
    eventSeq: 0,
    stepSeq: 0,
  };
}

function attachFullStore(
  ctx: { db: { namespace: string; query: unknown; execute: unknown } },
  store: FullStore,
) {
  ctx.db.query = async (sql: string, params: unknown[] = []) => {
    const q = sql.replace(/\s+/g, " ").trim();

    if (q.includes(".org_admins")) {
      return store.org_admins.filter((r) => r.company_id === params[0] && r.user_id === params[1]);
    }
    if (q.includes(".org_identities") && q.includes("AND role_key = $2")) {
      return store.org_identities.filter(
        (r) => r.company_id === params[0] && r.role_key === params[1],
      );
    }
    if (q.includes(".org_identities")) {
      return store.org_identities
        .filter((r) => r.company_id === params[0])
        .sort((a, b) => String(a.role_key).localeCompare(String(b.role_key)));
    }
    if (q.includes(".flow_idempotency")) {
      return store.flow_idempotency.filter(
        (r) => r.company_id === params[0] && r.idempotency_key === params[1],
      );
    }
    if (q.includes(".business_entities")) {
      return store.business_entities.filter(
        (r) => r.company_id === params[0] && r.entity_type === params[1] && r.entity_code === params[2],
      );
    }
    if (q.includes(".decision_memories")) {
      if (q.includes("AND scene = $2")) {
        return store.decision_memories
          .filter((r) => r.company_id === params[0] && r.scene === params[1] && r.status === "active")
          .slice(-Number(params[2] ?? 20))
          .reverse();
      }
      return store.decision_memories
        .filter((r) => r.company_id === params[0] && r.status === "active")
        .slice(-Number(params[1] ?? 20))
        .reverse();
    }
    if (q.includes(".company_events")) {
      return store.company_events
        .filter((r) => r.company_id === params[0] && Number(r.seq) > Number(params[1]))
        .sort((a, b) => Number(a.seq) - Number(b.seq))
        .slice(0, Number(params[2] ?? 50));
    }
    if (q.includes(".flow_definitions") && q.includes("AND scene = $2 AND version = $3")) {
      return store.flow_definitions.filter(
        (r) => r.company_id === params[0] && r.scene === params[1] && r.version === params[2],
      );
    }
    if (q.includes(".flow_definitions") && q.includes("AND scene = $2 AND enabled = true")) {
      return store.flow_definitions
        .filter((r) => r.company_id === params[0] && r.scene === params[1] && r.enabled === true)
        .slice(-1);
    }
    if (q.includes(".flow_definitions") && q.includes("AND id = $2")) {
      return store.flow_definitions.filter((r) => r.company_id === params[0] && r.id === params[1]);
    }
    if (q.includes(".flow_definitions")) {
      return store.flow_definitions.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".flow_cases") && q.includes("AND id = $2")) {
      return store.flow_cases.filter((r) => r.company_id === params[0] && r.id === params[1]);
    }
    if (q.includes(".flow_cases")) {
      return store.flow_cases.filter((r) => r.company_id === params[0]);
    }
    if (q.includes(".flow_steps")) {
      return store.flow_steps
        .filter((r) => r.company_id === params[0] && r.case_id === params[1])
        .sort((a, b) => Number(a.step_seq) - Number(b.step_seq));
    }
    if (q.includes(".feishu_sources") && q.includes("AND source_key = $2")) {
      return store.feishu_sources.filter((r) => r.company_id === params[0] && r.source_key === params[1]);
    }
    if (q.includes(".feishu_sources") && q.includes("AND id = $2")) {
      return store.feishu_sources.filter((r) => r.company_id === params[0] && r.id === params[1]);
    }
    return [];
  };

  ctx.db.execute = async (sql: string, params: unknown[] = []) => {
    const q = sql.replace(/\s+/g, " ").trim();
    const now = new Date().toISOString();

    if (q.startsWith("INSERT INTO") && q.includes(".org_admins")) {
      const idx = store.org_admins.findIndex(
        (r) => r.company_id === params[0] && r.user_id === params[1],
      );
      const row = { company_id: params[0], user_id: params[1], role: params[2], status: "active", handed_over_to: null };
      if (idx >= 0) store.org_admins[idx] = row;
      else store.org_admins.push(row);
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".org_admins")) {
      const row = store.org_admins.find(
        (r) => r.company_id === params[1] && r.user_id === params[2] && r.status === "active",
      );
      const hasOther = store.org_admins.some(
        (r) => r.company_id === params[1] && r.user_id !== params[2] && r.status === "active",
      );
      if (!row || !hasOther) return { rowCount: 0 };
      row.status = "disabled";
      row.handed_over_to = params[0];
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".org_identities")) {
      const idx = store.org_identities.findIndex(
        (r) => r.company_id === params[1] && r.role_key === params[2],
      );
      const row = {
        id: params[0], company_id: params[1], role_key: params[2],
        display_name: params[3], agent_id: params[4], status: "active", owned_by_company: true,
      };
      if (idx >= 0) store.org_identities[idx] = row;
      else store.org_identities.push(row);
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_idempotency")) {
      const exists = store.flow_idempotency.some(
        (r) => r.company_id === params[0] && r.idempotency_key === params[1],
      );
      if (exists) return { rowCount: 0 };
      store.flow_idempotency.push({
        company_id: params[0], idempotency_key: params[1], case_id: null,
        action: params[2], status: "pending", args_hash: params[3], result: "{}",
        created_at: params[4] ?? now,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_idempotency") && q.includes("SET created_at = $1")) {
      const cutoffMs = Date.parse(String(params[3]));
      const row = store.flow_idempotency.find(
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
      const row = store.flow_idempotency.find(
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
      const row = store.flow_idempotency.find(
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
      const before = store.flow_idempotency.length;
      store.flow_idempotency = store.flow_idempotency.filter(
        (r) =>
          !(
            r.company_id === params[0] &&
            r.idempotency_key === params[1] &&
            r.status === "pending" &&
            (!params[2] || String(r.created_at) === String(params[2]))
          ),
      );
      return { rowCount: before - store.flow_idempotency.length };
    }
    if (q.startsWith("DELETE FROM") && q.includes(".business_entities") && q.includes("source_rev < $3")) {
      const before = store.business_entities.length;
      store.business_entities = store.business_entities.filter(
        (r) => !(r.company_id === params[0] && r.source_id === params[1] && Number(r.source_rev) < Number(params[2])),
      );
      return { rowCount: before - store.business_entities.length };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".business_entities")) {
      const idx = store.business_entities.findIndex(
        (r) => r.company_id === params[1] && r.entity_type === params[2] && r.entity_code === params[3],
      );
      const row = {
        id: params[0], company_id: params[1], entity_type: params[2], entity_code: params[3],
        display_name: params[4], attributes: params[5], grants: params[6], source_id: params[7],
        source_rev: params[8], valid_until_ms: params[9], updated_at: now,
      };
      if (idx >= 0) store.business_entities[idx] = row;
      else store.business_entities.push(row);
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".decision_memories")) {
      store.decision_memories.push({
        id: params[0], company_id: params[1], scene: params[2], case_id: params[3],
        role_key: params[4], entity_refs: params[5], summary: params[6],
        rationale: params[7], source_revs: params[8], status: "active", created_at: now,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".company_events")) {
      store.eventSeq += 1;
      store.company_events.push({
        seq: store.eventSeq, company_id: params[0], event_type: params[1],
        entity_type: params[2], entity_id: params[3], payload: params[4], created_at: now,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_definitions")) {
      store.flow_definitions.push({
        id: params[0], company_id: params[1], scene: params[2], version: params[3],
        name: params[4], detail: params[5], spec: params[6], enabled: true,
        require_source: false, rev: 1, created_at: now, updated_at: now,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_cases")) {
      store.flow_cases.push({
        id: params[0], company_id: params[1], definition_id: params[2], scene: params[3],
        definition_version: params[4], name: params[5], state: "need", next_index: 0,
        materials: params[6], step_outputs: "{}", proofs: "[]",
        reference_source_id: params[7], reference_rev: params[8], linked_issue_id: params[9],
        active_approval_id: null, manual_transfer: false, delivery: null, message: "", rev: 1,
        created_at: now, updated_at: now,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_cases") && q.includes("SET linked_issue_id = $1")) {
      const target = store.flow_cases.find(
        (r) => r.company_id === params[1] && r.id === params[2] && r.linked_issue_id == null,
      );
      if (!target) return { rowCount: 0 };
      target.linked_issue_id = params[0];
      target.updated_at = now;
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_cases") && q.includes("SET active_approval_id = $1")) {
      const target = store.flow_cases.find(
        (r) =>
          r.company_id === params[1] &&
          r.id === params[2] &&
          Number(r.rev) === Number(params[3]) &&
          r.state === "review",
      );
      if (!target) return { rowCount: 0 };
      target.active_approval_id = params[0];
      target.updated_at = now;
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".flow_cases")) {
      const target = store.flow_cases.find(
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
      target.updated_at = now;
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".flow_steps")) {
      store.stepSeq += 1;
      store.flow_steps.push({
        id: params[0], step_seq: store.stepSeq, company_id: params[1], case_id: params[2],
        step_index: params[3], step_code: params[4], role_key: params[5], kind: params[6],
        summary: params[7], structured_output: params[8], approval_id: params[9],
        run_id: params[10], created_at: now,
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("INSERT INTO") && q.includes(".feishu_sources")) {
      store.feishu_sources.push({
        id: params[0], company_id: params[1], source_key: params[2], source_type: params[3],
        title: params[4], body: "", content_hash: "", rev: 1, lease_until_ms: 0,
        last_verified_ms: 0, next_sync_ms: 0, backoff_attempts: 0, last_error: null,
        review_required: false, sync_to_wiki: params[6], grants: params[5], config: params[7],
      });
      return { rowCount: 1 };
    }
    if (q.startsWith("UPDATE") && q.includes(".feishu_sources") && q.includes("SET title = $1")) {
      const row = store.feishu_sources.find(
        (r) => r.company_id === params[8] && r.id === params[9] && Number(r.rev) === Number(params[10]),
      );
      if (!row) return { rowCount: 0 };
      row.title = params[0]; row.body = params[1]; row.content_hash = params[2];
      row.rev = params[3]; row.lease_until_ms = params[4]; row.last_verified_ms = params[5];
      row.next_sync_ms = params[6]; row.backoff_attempts = 0; row.last_error = null;
      row.review_required = params[7];
      return { rowCount: 1 };
    }
    return { rowCount: 0 };
  };
}

function createServices(store: FullStore, deps: { fetchFn?: typeof fetch; now?: () => number } = {}) {
  const harness = createTestHarness({ manifest, capabilities: manifest.capabilities });
  harness.seed({ accessMembers: [{
    id: "member", companyId: COMPANY_A, principalType: "user", principalId: "reviewer",
    status: "active", membershipRole: "owner", grants: [], createdAt: new Date(), updatedAt: new Date(),
  }] });
  attachFullStore(harness.ctx as unknown as { db: { namespace: string; query: unknown; execute: unknown } }, store);
  attachAtomicStore(harness.ctx.db, store);
  harness.ctx.secrets.resolve = async () => "secret-val";
  const governance = new OrgGovernanceService(harness.ctx);
  const entities = new BusinessEntityStore(harness.ctx, { now: deps.now });
  const memories = new DecisionMemoryStore(harness.ctx);
  const events = new CompanyEventStream(harness.ctx);
  const flows = new FlowEngine(harness.ctx, { entities, memories, events });
  const feishu = new FeishuSyncService(harness.ctx, { ...deps, entities, events });
  return { governance, entities, memories, events, flows, feishu, harness };
}

describe("Six-Stage Architecture Acceptance Criteria", () => {
  it("keeps returned drafts in a managed single-role case but recalls only the accepted revision", async () => {
    const store = createFullStore();
    const { harness, memories } = createServices(store);
    const flows = new FlowEngine(harness.ctx, {
      memories,
      directory: {
        lock: () => { throw new Error("The unit flow does not configure a ganglion"); },
        mayDeliver: (row, actor, decision) =>
          row.companyId === COMPANY_A && actor === (decision === "return" ? "reviewer" : "decider"),
      },
    });
    const scene = "unit_creative";
    await flows.installDefinitions(COMPANY_A, "v1", [{
      scene, name: "内容策划",
      steps: [{ code: "D01", name: "独立执行", mode: "draft", role: "creative", roleName: "内容策划" }],
    }]);
    let view = await flows.startCase(COMPANY_A, {
      scene, boardUserId: "operator", materials: { 目标: "为收纳篮设计拍摄动作" },
    });
    const caseId = view.case.id;
    const draft = (draftText: string) => flows.submitStep(COMPANY_A, {
      caseId, expectedRev: view.case.rev, action: "draft", draftText,
      caller: { roleKey: "creative", agentId: "agent-creative" },
    });
    const decide = (decision: "accept" | "return", userId: string) => flows.decideDelivery(COMPANY_A, {
      caseId, expectedRev: view.case.rev, decision, caller: { userId, verifiedBoard: true },
      proof: decision === "return" ? "请核对本次拍摄的商品" : "已核对商品与镜头动作",
    });
    const rejected = "特写玻璃杯里的冷泡茶。";
    const accepted = "俯拍桌面物品放入收纳篮。";
    view = await draft(rejected);
    view = await decide("return", "reviewer");
    view = await draft(accepted);
    await expect(decide("accept", "operator")).rejects.toThrow(/复核人或决策人/);
    expect(store.decision_memories).toHaveLength(0);
    await decide("accept", "decider");
    expect(store.flow_steps.filter(s => s.kind === "draft").map(s => s.summary)).toEqual([rejected, accepted]);
    expect(await memories.recall(COMPANY_A, { scene })).toMatchObject([
      { caseId, rationale: `D01: ${accepted}` },
    ]);
  });

  it("Stage 2: Company-owned AI identities survive admin handover and disabling original admin", async () => {
    const store = createFullStore();
    const { governance, flows } = createServices(store);

    await governance.registerAdmin(COMPANY_A, "admin-origin");
    await governance.registerIdentity(COMPANY_A, { roleKey: "finance", displayName: "财务复核" });
    await governance.registerIdentity(COMPANY_A, { roleKey: "ops", displayName: "运营总助" });

    // Hand over administration and disable original admin (simulating employee/admin departure).
    const handover = await governance.handoverAdmin(COMPANY_A, "admin-origin", "admin-successor");
    expect(handover.disabledAdmin).toBe("admin-origin");
    expect(handover.activeAdmin).toBe("admin-successor");
    expect(handover.activeIdentities).toBe(2);

    // Departed admin is strictly blocked; successor admin is active.
    await expect(governance.assertActiveAdmin(COMPANY_A, "admin-origin")).rejects.toThrow(/not an active administrator/);
    await expect(governance.assertActiveAdmin(COMPANY_A, "admin-successor")).resolves.toBeUndefined();

    // Company-owned AI positions continue operating flows without interruption!
    const identities = await governance.listIdentities(COMPANY_A);
    expect(identities.every((i) => i.ownedByCompany && i.status === "active")).toBe(true);
    await flows.installDefinitions(COMPANY_A, "v1", [
      {
        scene: "continuity",
        name: "交接后连续运营测试",
        steps: [{ code: "S01", name: "起草", mode: "draft", role: "ops", roleName: "运营总助" }],
      },
    ]);
    const started = await flows.startCase(COMPANY_A, { scene: "continuity", materials: { 主题: "日常运营" } });
    expect(started.case.state).toBe("draft_pending");
  });

  it("Stage 3: Persisted flow recovers across server restart, replays idempotently without duplicate steps, and verifies handoff hash", async () => {
    const store = createFullStore();
    const svc1 = createServices(store);

    await svc1.flows.installDefinitions(COMPANY_A, "v1", [
      {
        scene: "restart-proof",
        name: "重启恢复与交接测试",
        steps: [
          { code: "STEP1", name: "上游起草", mode: "draft", role: "ops", roleName: "运营总助" },
          { code: "STEP2", name: "下游核验", mode: "gate", role: "finance", roleName: "财务复核", options: ["通过", "退回"] },
        ],
      },
    ]);

    const started = await svc1.flows.startCase(COMPANY_A, {
      scene: "restart-proof",
      idempotencyKey: "idem-start-1",
      materials: { 摘要: "初始材料" },
    });
    const drafted = await svc1.flows.submitStep(COMPANY_A, {
      caseId: started.case.id,
      expectedRev: started.case.rev,
      action: "draft",
      idempotencyKey: "idem-step1-1",
      draftText: "上游交付物 v1：口径已核对一致。",
    });
    expect(drafted.case.state).toBe("review");
    expect(drafted.latestHandoff?.fromStep).toBe("STEP1");
    expect(drafted.latestHandoff?.toStep).toBe("STEP2");
    const validHash = drafted.latestHandoff!.deliverableHash;

    // Simulate SERVER RESTART + CLIENT CLOSED: brand-new service instance over same persisted DB!
    const svcAfterRestart = createServices(store);
    // The plugin restarts, but the host also retains the issue and its pending card.
    const issueId = drafted.case.linkedIssueId!;
    const issue = await svc1.harness.ctx.issues.get(issueId, COMPANY_A);
    const cards = await svc1.harness.ctx.issues.listInteractions(issueId, COMPANY_A);
    expect(cards[0]?.id).toBe(drafted.case.activeApprovalId);
    svcAfterRestart.harness.seed({ issues: [issue!], issueInteractions: cards });

    // Replaying both start & step1 with same idempotencyKey + identical args returns cached committed view without duplicating!
    const replayedStart = await svcAfterRestart.flows.startCase(COMPANY_A, {
      scene: "restart-proof",
      idempotencyKey: "idem-start-1",
      materials: { 摘要: "初始材料" },
    });
    expect((replayedStart as { idempotentReplay?: boolean }).idempotentReplay).toBe(true);
    expect(store.flow_cases).toHaveLength(1);

    const replayedStep1 = await svcAfterRestart.flows.submitStep(COMPANY_A, {
      caseId: started.case.id,
      expectedRev: started.case.rev, // matching args replay safely after restart without duplicating!
      action: "draft",
      idempotencyKey: "idem-step1-1",
      draftText: "上游交付物 v1：口径已核对一致。",
    });
    expect((replayedStep1 as { idempotentReplay?: boolean }).idempotentReplay).toBe(true);
    expect(store.flow_steps).toHaveLength(1);

    // Downstream rejects tampered upstream handoff hash, accepts genuine hash, and completes!
    await expect(
      svcAfterRestart.flows.submitStep(COMPANY_A, {
        caseId: started.case.id,
        expectedRev: drafted.case.rev,
        action: "confirm",
        expectedUpstreamHash: "0000000000000000",
        decision: "通过",
        proof: "核验凭证编号 20261223",
      }),
    ).rejects.toThrow(/Upstream handoff hash mismatch/);

    const confirmed = await svcAfterRestart.flows.submitStep(COMPANY_A, {
      caseId: started.case.id,
      expectedRev: drafted.case.rev,
      action: "confirm",
      caller: { userId: "reviewer", isAdmin: true },
      idempotencyKey: "idem-step2-1",
      expectedUpstreamHash: validHash,
      decision: "通过",
      proof: "财务主管已核对上游交付哈希并批准。",
    });
    expect(confirmed.case.state).toBe("done");
    expect(store.flow_steps).toHaveLength(2);
  });

  it("Stage 4: Structured 4D business entities (customer/order/product/session) auto-hydrate latest valid version from Feishu", async () => {
    const store = createFullStore();
    let now = 1_700_000_000_000;
    let body = [
      "- 客户编号：CUST-100",
      "- 订单号：ORD-2026-88",
      "- 商品编号：SKU-501",
      "- 场次编号：LIVE-20261223-A",
      "- 资质结论：初审A级",
      "- 评级规则：标准版v1",
    ].join("\n");

    const mockFetch = (async (url: string) => {
      if (url.includes("/tenant_access_token/internal")) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: "t1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 0, data: { content: body } }), { status: 200 });
    }) as unknown as typeof fetch;

    const { feishu, entities, flows } = createServices(store, { fetchFn: mockFetch, now: () => now });
    const conn = await feishu.connect(COMPANY_A, {
      sourceKey: "haohu-ops-ledger",
      sourceType: "docx",
      title: "运营业务台账",
      token: "docx_ledger",
      appIdSecretRef: { type: "secret_ref", secretId: "a" },
      appSecretRef: { type: "secret_ref", secretId: "s" },
      grants: ["risk", "ops"],
    });
    expect(conn.indexedEntities).toBe(4);

    // Lookup across all 4 dimensions with authorized roleKey (`risk`)!
    const found = await entities.lookup(
      COMPANY_A,
      {
        customer: "CUST-100",
        order: "ORD-2026-88",
        product: "SKU-501",
        session: "LIVE-20261223-A",
      },
      { roleKey: "risk" },
    );
    expect(found.entities).toHaveLength(4);
    expect(found.mergedAttributes.资质结论).toBe("初审A级");

    // Business material changes in Feishu (within active lease) -> AI automatically uses rev 2!
    now += 60_000;
    body = body.replace("初审A级", "复审S级").replace("标准版v1", "大促版v2");
    await feishu.syncSource(COMPANY_A, conn.sourceId);

    await flows.installDefinitions(COMPANY_A, "v1", [
      {
        scene: "entity-auto",
        name: "实体自动取数流程",
        steps: [
          {
            code: "E01",
            name: "风控复核",
            mode: "gate",
            role: "risk",
            roleName: "商务风控",
            requiredFields: ["资质结论", "评级规则"],
          },
        ],
      },
    ]);

    const started = await flows.startCase(COMPANY_A, {
      scene: "entity-auto",
      entityRefs: { customer: "CUST-100", order: "ORD-2026-88" },
      auth: { roleKey: "risk" },
    });
    // Automatically jumped straight to `review` with rev 2 values!
    expect(started.case.state).toBe("review");
    expect(started.case.materials.资质结论?.value).toBe("复审S级");
    expect(started.case.materials.评级规则?.value).toBe("大促版v2");
  });

  it("Stage 5: All 5 Haohu formal flows (76 steps, all 12 calculators) complete delivery and distill decision memories", async () => {
    const store = createFullStore();
    const { flows, memories } = createServices(store);

    const pack = acceptancePack();
    expect(pack.plans).toHaveLength(5);
    const steps = pack.plans.flatMap((plan) => plan.steps);
    expect(steps).toHaveLength(76);
    expect(new Set(steps.filter((step) => step.mode === "compute").map((step) => step.code)).size).toBe(12);
    await flows.installDefinitions(COMPANY_A, pack.version, pack.plans);

    // Complete deterministic inputs covering all 12 Haohu calculators + A06/E03/N10 required fields.
    const allMaterials: Record<string, string> = {
      // A06 / E03 / N10 required fields
      资质结论: "主体资质完备",
      历史回款: "近三期准时回款",
      在外余额: "低风险敞口",
      评级规则: "A级标准准入",
      指标定义卡: "2026Q4经营口径卡",
      可比期明细: "2026-11基期明细已对齐",
      活动日历: "双十二大促日历",
      关联包裹: "PKG-2026-001",
      出库时间: "2026-12-20",
      服务时限: "48h",
      最新轨迹: "已签收复核完成",
      收货反馈: "确认进入核销",
      // C12 & C16
      请求账户: "ACCT-01",
      到账账户: "ACCT-01",
      请求金额分: "50000",
      到账金额分: "50000",
      请求单号: "REQ-01",
      回执原单号: "REQ-01",
      充值流水: "TXN-01",
      充值终态: "成功",
      账户: "ACCT-01",
      币种: "CNY",
      截止时点: "2026-12-23",
      期初分: "10000",
      充值分: "50000",
      消耗分: "20000",
      净调整分: "0",
      转出分: "0",
      期末分: "40000",
      // K11, Q04, Q06, L11
      时段: "2026-12-22晚场",
      基期: "2026-12-15晚场",
      延迟分钟: "5",
      最低样本: "100",
      偏差阈值百分点: "3",
      本期漏斗: "10000,4000,2000,800,160",
      基期漏斗: "10000,4200,2100,840,170",
      指标: "点击转化率",
      本期值: "800",
      基线值: "840",
      绝对偏差阈值: "30",
      样本量: "2000",
      分项贡献: "货盘:-25,流量:-15",
      计划ID: "PLAN-01",
      关联ID: "REL-01",
      统计窗口: "7天归因",
      总流量: "1000",
      自然: "400",
      付费: "500",
      其他: "100",
      未知: "50",
      重叠: "50",
      // O09, R10, R12
      支付单号: "PAY-01",
      退款号: "REF-01",
      回执支付单号: "PAY-01",
      回执退款号: "REF-01",
      核准分: "10000",
      已退分: "10000",
      渠道终态: "已到账",
      入账凭证: "VCH-01",
      期间: "2026-12",
      税费口径: "含税",
      实付分: "100000",
      退款分: "10000",
      补贴分: "5000",
      销售成本分: "45000",
      变动费用分: "10000",
      分摊版本: "v2",
      未分摊分: "2000",
      退款成熟度: "T+15",
      是否暂估: "否",
      // E15, F13, M03
      汇总口径: "全渠道汇总",
      总目标: "1000",
      渠道目标: "直播:600,货架:400",
      商品: "SKU-001",
      库存时点: "2026-12-23",
      可售量: "500",
      独占配额: "直播:200,达人:100",
      共享池: "150",
      共同扣减规则: "按支付扣减",
      规则版本: "PRICE-V2",
      优惠资格: "满减券可用",
      数量: "2",
      单价分: "10000",
      优惠分: "2000",
      运费分: "500",
      实测分: "18500",
    };

    for (const scene of ["admit", "creative", "live", "return", "trade"]) {
      let view = await flows.startCase(COMPANY_A, { scene, materials: allMaterials });
      let guard = 0;
      while (view.case.state !== "done" && guard < 40) {
        guard += 1;
        if (view.case.state === "draft_pending") {
          view = await flows.submitStep(COMPANY_A, {
            caseId: view.case.id,
            expectedRev: view.case.rev,
            action: "draft",
            draftText: `${view.currentStep!.code} 内部脱敏草稿已完成，依据当前核算结果与口径卡生成。`,
          });
        } else if (view.case.state === "review") {
          const decision = view.currentStep!.options[0]!; // e.g. "通过" / "涉及投放" / "仅退款"
          view = await flows.submitStep(COMPANY_A, {
            caseId: view.case.id,
            expectedRev: view.case.rev,
            action: "confirm",
            caller: { userId: "reviewer", isAdmin: true },
            decision,
            proof: `${view.currentStep!.code} 负责人已核验脱敏材料与回执，准予推进。`,
          });
        } else {
          throw new Error(`Unexpected state ${view.case.state} on scene ${scene}: ${view.case.message}`);
        }
      }
      expect(view.case.state).toBe("done");

      const delivered = await flows.decideDelivery(COMPANY_A, {
        caseId: view.case.id,
        expectedRev: view.case.rev,
        decision: "accept",
        proof: `正式验收通过：${scene} 交付物与核算口径一致。`,
        actor: "ops-director",
      });
      expect(delivered.case.delivery?.decision).toBe("accept");
      expect(delivered.case.delivery?.memoryId).toBeTruthy();
    }

    // All 5 formal flows distilled durable organizational decision memories!
    const allMemories = await memories.recall(COMPANY_A, { limit: 20 });
    expect(allMemories).toHaveLength(5);
    expect(new Set(allMemories.map((m) => m.scene))).toEqual(
      new Set(["admit", "creative", "live", "return", "trade"]),
    );
  });

  it("Stage 6: Multi-organization deployment enforces strict data, memory, entity, and event isolation between Company A and Company B", async () => {
    const store = createFullStore();
    const { flows, entities, memories, events } = createServices(store);

    const planA: FlowDefinitionSpec = {
      scene: "alpha-ops",
      name: "公司A机密运营流程",
      steps: [{ code: "A1", name: "起草", mode: "draft", role: "ops", roleName: "运营" }],
    };
    const planB: FlowDefinitionSpec = {
      scene: "beta-ops",
      name: "公司B独立交付流程",
      steps: [{ code: "B1", name: "起草", mode: "draft", role: "ops", roleName: "交付" }],
    };

    await flows.installDefinitions(COMPANY_A, "v1", [planA]);
    await flows.installDefinitions(COMPANY_B, "v1", [planB]);

    await entities.upsert(COMPANY_A, {
      entityType: "customer",
      entityCode: "SHARED-CODE",
      attributes: { 机密等级: "公司A专属机密" },
    });
    await entities.upsert(COMPANY_B, {
      entityType: "customer",
      entityCode: "SHARED-CODE",
      attributes: { 机密等级: "公司B独立数据" },
    });

    const caseA = await flows.startCase(COMPANY_A, { scene: "alpha-ops", materials: { 主题: "A机密" } });
    const caseB = await flows.startCase(COMPANY_B, { scene: "beta-ops", materials: { 主题: "B公开" } });

    await memories.record(COMPANY_A, { scene: "alpha-ops", summary: "公司A决策记忆-绝密" });
    await memories.record(COMPANY_B, { scene: "beta-ops", summary: "公司B决策记忆-独立" });

    // Cross-company reads MUST fail or return strictly scoped results!
    await expect(flows.readCase(COMPANY_B, caseA.case.id)).rejects.toThrow(/not found/);
    await expect(flows.readCase(COMPANY_A, caseB.case.id)).rejects.toThrow(/not found/);

    const listB = await flows.listFlows(COMPANY_B);
    expect(listB.definitions.map((d) => d.scene)).toEqual(["beta-ops"]);
    expect(listB.cases.map((c) => c.id)).toEqual([caseB.case.id]);

    const entA = await entities.lookup(COMPANY_A, { customer: "SHARED-CODE" });
    const entB = await entities.lookup(COMPANY_B, { customer: "SHARED-CODE" });
    expect(entA.mergedAttributes.机密等级).toBe("公司A专属机密");
    expect(entB.mergedAttributes.机密等级).toBe("公司B独立数据");

    const memB = await memories.recall(COMPANY_B);
    expect(JSON.stringify(memB)).not.toContain("公司A");

    // Tenant-isolated event streams NEVER leak cross-company events!
    const eventsA = await events.poll(COMPANY_A, 0, 100);
    const eventsB = await events.poll(COMPANY_B, 0, 100);
    expect(eventsA.events.length).toBeGreaterThan(0);
    expect(eventsB.events.length).toBeGreaterThan(0);
    expect(eventsA.events.every((e) => e.companyId === COMPANY_A)).toBe(true);
    expect(eventsB.events.every((e) => e.companyId === COMPANY_B)).toBe(true);
    expect(JSON.stringify(eventsB.events)).not.toContain(caseA.case.id);
  });
});
