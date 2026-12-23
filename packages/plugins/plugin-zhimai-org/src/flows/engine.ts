import { createHash, randomUUID } from "node:crypto";
import type { PluginContext } from "@paperclipai/plugin-sdk";
import { CalculatorRegistry, parseStructuredText } from "./calculators.js";
import type { BusinessEntityStore, EntityAuthContext, EntityRefs } from "../entities/store.js";
import type { DecisionMemoryStore } from "../memory/decisions.js";
import type { CompanyEventStream } from "../events/stream.js";

export type StepMode = "gate" | "compute" | "draft";

export type FlowStepSpec = {
  code: string;
  name: string;
  mode: StepMode;
  role: string;
  roleName: string;
  skill?: string;
  input?: string;
  output?: string;
  check?: string;
  fail?: string;
  requiredFields?: string[];
  draftAllowedFields?: string[];
  calculatorPack?: string;
  branches?: Record<string, string>;
  options?: string[];
};

export type FlowDefinitionSpec = {
  scene: string;
  name: string;
  detail?: string;
  steps: FlowStepSpec[];
};

export type MaterialEntry = {
  value: string;
  origin: "feishu" | "user" | "calc" | "entity";
  stepCode?: string;
  sourceRev?: number;
  updatedAt: string;
};

export type StepProof = {
  stepCode: string;
  decision: string;
  proof: string;
  approvalId?: string;
  at: string;
};

/**
 * Stage 3: Unified upstream -> downstream handoff contract.
 * Downstream steps verify the upstream deliverable hash before proceeding.
 */
export type HandoffEnvelope = {
  fromStep: string;
  toStep: string | null;
  roleKey: string;
  kind: "checked" | "confirmed" | "draft";
  deliverableHash: string;
  sanitizedSummary: string;
  verifiedAt: string;
};

export type FlowDelivery = {
  decision: "accept" | "return";
  proof: string;
  actor: string;
  at: string;
  rev: number;
  memoryId?: string;
};

export type FlowCaseState = "need" | "review" | "draft_pending" | "done" | "stopped";

export type FlowCaseRecord = {
  id: string;
  companyId: string;
  definitionId: string;
  scene: string;
  definitionVersion: string;
  name: string;
  state: FlowCaseState;
  nextIndex: number;
  materials: Record<string, MaterialEntry>;
  stepOutputs: Record<string, Record<string, string | number>>;
  proofs: StepProof[];
  referenceSourceId: string | null;
  referenceRev: number | null;
  linkedIssueId: string | null;
  activeApprovalId: string | null;
  manualTransfer: boolean;
  delivery: FlowDelivery | null;
  message: string;
  rev: number;
  createdAt: string;
  updatedAt: string;
};

export type FlowStepLog = {
  id: string;
  stepIndex: number;
  stepCode: string;
  roleKey: string;
  kind: "checked" | "confirmed" | "draft" | "need" | "review";
  summary: string;
  structuredOutput: Record<string, unknown>;
  approvalId: string | null;
  runId: string | null;
  createdAt: string;
};

export type SanitizedCaseSummary = {
  id: string;
  companyId: string;
  definitionId: string;
  scene: string;
  definitionVersion: string;
  name: string;
  state: FlowCaseState;
  nextIndex: number;
  materialKeys: string[];
  completedOutputSteps: string[];
  proofCount: number;
  referenceSourceId: string | null;
  referenceRev: number | null;
  linkedIssueId: string | null;
  activeApprovalId: string | null;
  manualTransfer: boolean;
  delivery: { decision: "accept" | "return"; actor: string; at: string; rev: number; memoryId?: string } | null;
  message: string;
  rev: number;
  createdAt: string;
  updatedAt: string;
};

export type SanitizedCaseView = {
  case: SanitizedCaseSummary;
  currentStep: {
    index: number;
    code: string;
    name: string;
    mode: StepMode;
    role: string;
    roleName: string;
    requiredFields: string[];
    options: string[];
    output: string;
    check: string;
  } | null;
  latestHandoff: HandoffEnvelope | null;
  draftContext: {
    allowedMaterials: Record<string, string>;
    priorSummaries: Array<{ stepCode: string; kind: string; summary: string }>;
    incomingHandoff: HandoffEnvelope | null;
  } | null;
  steps: Array<{
    stepIndex: number;
    stepCode: string;
    roleKey: string;
    kind: FlowStepLog["kind"];
    sanitizedSummary: string;
    handoffHash: string | null;
    createdAt: string;
  }>;
  idempotentReplay?: boolean;
};

const SCENE_RE = /^[a-z][a-z0-9_-]{0,47}$/;
const STEP_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const VERSION_RE = /^[A-Za-z0-9._-]{1,64}$/;
const PENDING_LOCK_TTL_MS = 5 * 60_000;

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function stableHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function detectSensitiveLeak(text: string): string | null {
  const value = text.normalize("NFKC");
  if (/\bAKIA[0-9A-Z]{16}\b/.test(value)) return "aws_access_key";
  if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/.test(value))
    return "github_token";
  if (/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/.test(value)) return "slack_token";
  if (/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(value)) return "jwt";
  if (/\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis):\/\/\S+/i.test(value)) return "db_uri";
  if (/\bcli_[a-f0-9]{16,}\b/i.test(value)) return "feishu_app_id";
  if (
    /(?:银行卡号|身份证号|手机号|联系电话|收款账户|请求账户|到账账户|账户|充值流水|入账凭证|回单号|支付单号|退款号|请求单号|回执原单号|回执支付单号|回执退款号)\s*[:=：＝]\s*\S+/.test(
      value,
    )
  )
    return "pii_or_account";
  if (/\b\d{16,19}\b/.test(value)) return "bank_card_or_id";
  if (/[¥￥$€£]\s*\d|(?:RMB|USD|CNY)\s*\d/i.test(value)) return "raw_currency";
  if (/[分元]\s*[:=：＝]\s*[-+]?\d/.test(value)) return "raw_amount_field";
  return null;
}

export type FlowCallerContext = {
  userId?: string;
  agentId?: string;
  roleKey?: string;
  roleKeys?: string[];
  isAdmin?: boolean;
};

function callerHasRole(caller: FlowCallerContext | undefined, requiredRole: string): boolean {
  if (caller?.isAdmin) return true;
  const roles = new Set<string>(
    [...(caller?.roleKeys ?? []), ...(caller?.roleKey ? [caller.roleKey] : [])]
      .map((r) => r.trim())
      .filter(Boolean),
  );
  return roles.has(requiredRole);
}

function callerMatchesGrants(
  caller: EntityAuthContext | FlowCallerContext | undefined,
  grants: string[],
): boolean {
  if (grants.length === 0) return true;
  if (caller?.isAdmin) return true;
  const roles = new Set<string>(
    [...(caller?.roleKeys ?? []), ...(caller?.roleKey ? [caller.roleKey] : [])]
      .map((r) => r.trim())
      .filter(Boolean),
  );
  return grants.some((g) => roles.has(g));
}

export function computeHandoffHash(stepCode: string, summary: string, outputs: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify({ stepCode, summary, outputs }))
    .digest("hex")
    .slice(0, 16);
}

export function sanitizeCaseSummary(row: FlowCaseRecord): SanitizedCaseSummary {
  return {
    id: row.id,
    companyId: row.companyId,
    definitionId: row.definitionId,
    scene: row.scene,
    definitionVersion: row.definitionVersion,
    name: row.name,
    state: row.state,
    nextIndex: row.nextIndex,
    materialKeys: Object.keys(row.materials).filter((k) => !k.startsWith("__")),
    completedOutputSteps: Object.keys(row.stepOutputs),
    proofCount: row.proofs.length,
    referenceSourceId: row.referenceSourceId,
    referenceRev: row.referenceRev,
    linkedIssueId: row.linkedIssueId,
    activeApprovalId: row.activeApprovalId,
    manualTransfer: row.manualTransfer,
    delivery: row.delivery
      ? {
          decision: row.delivery.decision,
          actor: row.delivery.actor,
          at: row.delivery.at,
          rev: row.delivery.rev,
          ...(row.delivery.memoryId ? { memoryId: row.delivery.memoryId } : {}),
        }
      : null,
    message: detectSensitiveLeak(row.message) ? "步骤状态已更新（敏感数值保留于本地账本）。" : row.message,
    rev: row.rev,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Produce an LLM-safe projection of a flow case view: strips raw `materials`,
 * raw numeric `stepOutputs`, raw `proofs`, `delivery.proof`, and any sensitive
 * step summaries so no raw amounts/accounts/credentials cross into model context.
 */
export function sanitizeCaseView(
  view: Awaited<ReturnType<FlowEngine["readCase"]>> & { idempotentReplay?: boolean },
): SanitizedCaseView {
  return {
    case: sanitizeCaseSummary(view.case),
    currentStep: view.currentStep,
    latestHandoff: view.latestHandoff,
    draftContext: view.draftContext,
    steps: view.steps.map((s) => {
      const handoff = s.structuredOutput.handoff as HandoffEnvelope | undefined;
      const safeSummary =
        handoff?.sanitizedSummary ??
        (typeof s.structuredOutput.draftSummary === "string"
          ? s.structuredOutput.draftSummary
          : detectSensitiveLeak(s.summary)
            ? `${s.stepCode} 已完成（原始数值保留于本地账本）`
            : s.summary);
      return {
        stepIndex: s.stepIndex,
        stepCode: s.stepCode,
        roleKey: s.roleKey,
        kind: s.kind,
        sanitizedSummary: safeSummary,
        handoffHash: handoff?.deliverableHash ?? null,
        createdAt: s.createdAt,
      };
    }),
    ...(view.idempotentReplay ? { idempotentReplay: true } : {}),
  };
}

function validatePlan(raw: FlowDefinitionSpec): FlowDefinitionSpec {
  if (!SCENE_RE.test(raw.scene)) throw new Error(`Invalid scene identifier: ${raw.scene}`);
  if (!raw.name || raw.name.trim().length === 0 || raw.name.length > 140) {
    throw new Error(`Invalid flow name for scene ${raw.scene}`);
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > 100) {
    throw new Error(`Flow ${raw.scene} must contain 1..100 steps`);
  }
  const seenCodes = new Set<string>();
  for (const step of raw.steps) {
    if (!STEP_CODE_RE.test(step.code)) throw new Error(`Invalid step code: ${step.code}`);
    if (seenCodes.has(step.code)) throw new Error(`Duplicate step code ${step.code} in scene ${raw.scene}`);
    seenCodes.add(step.code);
    if (!["gate", "compute", "draft"].includes(step.mode)) {
      throw new Error(`Invalid step mode ${step.mode} for step ${step.code}`);
    }
    if (!step.role || !step.roleName) throw new Error(`Step ${step.code} requires role and roleName`);
  }
  for (const step of raw.steps) {
    if (!step.branches) continue;
    for (const [decision, target] of Object.entries(step.branches)) {
      if (target === "$end" || target === "$manual") continue;
      if (!seenCodes.has(target)) {
        throw new Error(
          `Step ${step.code} branch "${decision}" targets unknown step "${target}" in scene ${raw.scene}`,
        );
      }
    }
  }
  return raw;
}

function table(ctx: PluginContext, name: string): string {
  return `${ctx.db.namespace}.${name}`;
}

function asRecord<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return (value ?? fallback) as T;
}

function mapCaseRow(row: Record<string, unknown>): FlowCaseRecord {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    definitionId: String(row.definition_id),
    scene: String(row.scene),
    definitionVersion: String(row.definition_version),
    name: String(row.name),
    state: String(row.state) as FlowCaseState,
    nextIndex: Number(row.next_index),
    materials: asRecord<Record<string, MaterialEntry>>(row.materials, {}),
    stepOutputs: asRecord<Record<string, Record<string, string | number>>>(row.step_outputs, {}),
    proofs: asRecord<StepProof[]>(row.proofs, []),
    referenceSourceId: row.reference_source_id ? String(row.reference_source_id) : null,
    referenceRev: row.reference_rev != null ? Number(row.reference_rev) : null,
    linkedIssueId: row.linked_issue_id ? String(row.linked_issue_id) : null,
    activeApprovalId: row.active_approval_id ? String(row.active_approval_id) : null,
    manualTransfer: Boolean(row.manual_transfer),
    delivery: row.delivery ? asRecord<FlowDelivery | null>(row.delivery, null) : null,
    message: String(row.message ?? ""),
    rev: Number(row.rev),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function buildSanitizedDraftContext(
  step: FlowStepSpec,
  materials: Record<string, MaterialEntry>,
  steps: FlowStepLog[],
): {
  allowedMaterials: Record<string, string>;
  priorSummaries: Array<{ stepCode: string; kind: string; summary: string }>;
  incomingHandoff: HandoffEnvelope | null;
} {
  const allowedMaterials: Record<string, string> = {};
  // Fail CLOSED: only explicitly whitelisted `draftAllowedFields` or `requiredFields`
  // cross into LLM draft context; omitting both yields an empty whitelist!
  const whitelist = new Set<string>(
    step.draftAllowedFields ?? step.requiredFields ?? [],
  );

  for (const [key, entry] of Object.entries(materials)) {
    if (key.startsWith("__")) continue;
    if (!whitelist.has(key)) continue;
    const candidate = `${key}=${entry.value}`;
    if (detectSensitiveLeak(candidate)) continue;
    allowedMaterials[key] = entry.value;
  }

  const completed = steps.filter(
    (s) => s.kind === "checked" || s.kind === "draft" || s.kind === "confirmed",
  );
  const priorSummaries = completed.map((s) => {
    if (s.kind === "confirmed") {
      const decision =
        typeof s.structuredOutput.decision === "string" ? s.structuredOutput.decision : "已确认";
      return { stepCode: s.stepCode, kind: s.kind, summary: `${s.stepCode} 人工核验结论：${decision}` };
    }
    const safeSummary =
      typeof s.structuredOutput.draftSummary === "string"
        ? s.structuredOutput.draftSummary
        : detectSensitiveLeak(s.summary)
          ? `${s.stepCode} 已完成（原始数值保留于本地账本，未跨模型边界）`
          : s.summary;
    return { stepCode: s.stepCode, kind: s.kind, summary: safeSummary };
  });

  const last = completed.at(-1);
  const incomingHandoff = (last?.structuredOutput.handoff as HandoffEnvelope | undefined) ?? null;

  return { allowedMaterials, priorSummaries, incomingHandoff };
}

function findRewindIndex(spec: FlowDefinitionSpec, currentIndex: number): number {
  for (let i = currentIndex - 1; i >= 0; i -= 1) {
    if (spec.steps[i]!.mode === "draft" || spec.steps[i]!.mode === "compute") {
      return i;
    }
  }
  return Math.max(0, currentIndex - 1);
}

export type FlowEngineDeps = {
  calculators?: CalculatorRegistry;
  entities?: BusinessEntityStore;
  memories?: DecisionMemoryStore;
  events?: CompanyEventStream;
  now?: () => number;
};

export class FlowEngine {
  private readonly calculators: CalculatorRegistry;
  private readonly entities?: BusinessEntityStore;
  private readonly memories?: DecisionMemoryStore;
  private readonly events?: CompanyEventStream;
  private readonly now: () => number;

  constructor(private readonly ctx: PluginContext, deps: FlowEngineDeps = {}) {
    this.calculators = deps.calculators ?? new CalculatorRegistry();
    this.entities = deps.entities;
    this.memories = deps.memories;
    this.events = deps.events;
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Atomically reserve an idempotency key BEFORE performing any mutations or external calls.
   * Rejects reusing a key with different action/arguments and rejects concurrent in-flight duplicates.
   */
  private async reserveIdempotency<T>(
    companyId: string,
    key: string | undefined,
    action: string,
    argsFingerprint: unknown,
  ): Promise<
    | { reserved: false; replay?: T }
    | { reserved: true; key: string; lockTimestamp: string; existingCaseId: string | null }
  > {
    const cleanKey = key?.trim();
    if (!cleanKey) return { reserved: false };
    const argsHash = stableHash({ action, argsFingerprint });
    const nowIso = new Date(this.now()).toISOString();

    const inserted = await this.ctx.db.execute(
      `INSERT INTO ${table(this.ctx, "flow_idempotency")}
       (company_id, idempotency_key, case_id, action, status, args_hash, result, created_at)
       VALUES ($1, $2, NULL, $3, 'pending', $4, '{}'::jsonb, $5::timestamptz)
       ON CONFLICT (company_id, idempotency_key) DO NOTHING`,
      [companyId, cleanKey, action, argsHash, nowIso],
    );

    if (inserted.rowCount === 1) {
      return { reserved: true, key: cleanKey, lockTimestamp: nowIso, existingCaseId: null };
    }

    const existing = await this.ctx.db.query<{
      case_id: string | null;
      action: string;
      status: string;
      args_hash: string;
      result: unknown;
      created_at?: string;
    }>(
      `SELECT case_id, action, status, args_hash, result, created_at FROM ${table(this.ctx, "flow_idempotency")}
       WHERE company_id = $1 AND idempotency_key = $2`,
      [companyId, cleanKey],
    );
    const row = existing[0];
    if (!row) {
      throw new Error(`Idempotency reservation failed for key "${cleanKey}"; retry.`);
    }
    if (row.action !== action || (row.args_hash && row.args_hash !== argsHash)) {
      throw new Error(
        `Idempotency key "${cleanKey}" was already used for a different action or arguments.`,
      );
    }
    if (row.status === "completed") {
      return { reserved: false, replay: asRecord<T>(row.result, null as unknown as T) };
    }
    // Crash recovery: reclaim orphaned `pending` reservations older than PENDING_LOCK_TTL_MS
    // for the same action/arguments, carrying over any `case_id` created prior to crash.
    const createdMs = row.created_at ? Date.parse(String(row.created_at)) : NaN;
    if (Number.isFinite(createdMs) && this.now() - createdMs >= PENDING_LOCK_TTL_MS) {
      const cutoffIso = new Date(this.now() - PENDING_LOCK_TTL_MS).toISOString();
      const reclaimed = await this.ctx.db.execute(
        `UPDATE ${table(this.ctx, "flow_idempotency")}
         SET created_at = $1::timestamptz
         WHERE company_id = $2 AND idempotency_key = $3 AND status = 'pending' AND created_at <= $4::timestamptz`,
        [nowIso, companyId, cleanKey, cutoffIso],
      );
      if (reclaimed.rowCount === 1) {
        return {
          reserved: true,
          key: cleanKey,
          lockTimestamp: nowIso,
          existingCaseId: row.case_id ? String(row.case_id) : null,
        };
      }
    }
    throw new Error(
      `Idempotency key "${cleanKey}" is currently in progress; inspect case state before retrying.`,
    );
  }

  private async bindIdempotencyCase(
    companyId: string,
    key: string | undefined,
    lockTimestamp: string | undefined,
    caseId: string,
  ): Promise<void> {
    if (!key || !lockTimestamp) return;
    await this.ctx.db.execute(
      `UPDATE ${table(this.ctx, "flow_idempotency")}
       SET case_id = $1
       WHERE company_id = $2 AND idempotency_key = $3 AND status = 'pending' AND created_at = $4::timestamptz`,
      [caseId, companyId, key, lockTimestamp],
    );
  }

  private async commitIdempotency(
    companyId: string,
    key: string | undefined,
    lockTimestamp: string | undefined,
    caseId: string,
    result: unknown,
  ): Promise<void> {
    if (!key || !lockTimestamp) return;
    await this.ctx.db.execute(
      `UPDATE ${table(this.ctx, "flow_idempotency")}
       SET case_id = $1, status = 'completed', result = $2::jsonb
       WHERE company_id = $3 AND idempotency_key = $4 AND status = 'pending' AND created_at = $5::timestamptz`,
      [caseId, JSON.stringify(result), companyId, key, lockTimestamp],
    );
  }

  private async releaseIdempotency(
    companyId: string,
    key: string | undefined,
    lockTimestamp: string | undefined,
  ): Promise<void> {
    if (!key || !lockTimestamp) return;
    await this.ctx.db.execute(
      `DELETE FROM ${table(this.ctx, "flow_idempotency")}
       WHERE company_id = $1 AND idempotency_key = $2 AND status = 'pending' AND created_at = $3::timestamptz`,
      [companyId, key, lockTimestamp],
    );
  }

  async installDefinitions(
    companyId: string,
    version: string,
    plans: FlowDefinitionSpec[],
  ): Promise<{ installed: Array<{ id: string; scene: string; version: string; name: string }> }> {
    if (!VERSION_RE.test(version)) throw new Error(`Invalid flow pack version: ${version}`);
    if (!Array.isArray(plans) || plans.length === 0 || plans.length > 32) {
      throw new Error("plans must contain 1..32 definitions");
    }
    const seenScenes = new Set<string>();
    const validated = plans.map((p) => {
      const clean = validatePlan(p);
      if (seenScenes.has(clean.scene)) throw new Error(`Duplicate scene ${clean.scene} in install pack`);
      seenScenes.add(clean.scene);
      return clean;
    });

    const installed: Array<{ id: string; scene: string; version: string; name: string }> = [];
    for (const def of validated) {
      const existing = await this.ctx.db.query<{ id: string; spec: unknown }>(
        `SELECT id, spec FROM ${table(this.ctx, "flow_definitions")}
         WHERE company_id = $1 AND scene = $2 AND version = $3`,
        [companyId, def.scene, version],
      );
      if (existing.length > 0) {
        const prev = asRecord<FlowDefinitionSpec>(existing[0]!.spec, def);
        if (JSON.stringify(prev) === JSON.stringify(def)) {
          installed.push({ id: existing[0]!.id, scene: def.scene, version, name: def.name });
          continue;
        }
        throw new Error(
          `Scene "${def.scene}" version "${version}" already exists with a different definition; publish a new version instead (v1 -> v2 upgrade supported).`,
        );
      }
      const id = randomUUID();
      await this.ctx.db.execute(
        `INSERT INTO ${table(this.ctx, "flow_definitions")}
         (id, company_id, scene, version, name, detail, spec, enabled, require_source, rev)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, true, false, 1)`,
        [id, companyId, def.scene, version, def.name, def.detail ?? "", JSON.stringify(def)],
      );
      installed.push({ id, scene: def.scene, version, name: def.name });
    }

    await this.ctx.activity.log({
      companyId,
      message: `Installed flow pack version ${version} (${installed.map((i) => i.scene).join(", ")})`,
      entityType: "plugin_flow_pack",
      metadata: { version, scenes: installed.map((i) => i.scene) },
    });
    await this.events?.emit(companyId, "flow.pack_installed", "flow_pack", version, {
      scenes: installed.map((i) => i.scene),
    });

    return { installed };
  }

  async listFlows(
    companyId: string,
    filter: { scene?: string; state?: string; limit?: number } = {},
  ) {
    const definitions = await this.ctx.db.query<{
      id: string;
      scene: string;
      version: string;
      name: string;
      detail: string;
      enabled: boolean;
      require_source: boolean;
      rev: number;
      spec: unknown;
      updated_at: string;
    }>(
      `SELECT id, scene, version, name, detail, enabled, require_source, rev, spec, updated_at
       FROM ${table(this.ctx, "flow_definitions")}
       WHERE company_id = $1
       ORDER BY updated_at DESC, scene ASC`,
      [companyId],
    );

    const limit = clampInt(filter.limit, 30, 1, 100);
    const params: unknown[] = [companyId];
    const clauses = ["company_id = $1"];
    if (filter.scene) {
      params.push(filter.scene);
      clauses.push(`scene = $${params.length}`);
    }
    if (filter.state) {
      params.push(filter.state);
      clauses.push(`state = $${params.length}`);
    }
    params.push(limit);

    const caseRows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${table(this.ctx, "flow_cases")}
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC
       LIMIT $${params.length}`,
      params,
    );

    return {
      definitions: definitions.map((d) => {
        const spec = asRecord<FlowDefinitionSpec>(d.spec, { scene: d.scene, name: d.name, steps: [] });
        return {
          id: d.id,
          scene: d.scene,
          version: d.version,
          name: d.name,
          detail: d.detail,
          enabled: d.enabled,
          requireSource: d.require_source,
          rev: d.rev,
          stepCount: spec.steps.length,
          updatedAt: d.updated_at,
        };
      }),
      cases: caseRows.map(mapCaseRow),
    };
  }

  async startCase(
    companyId: string,
    input: {
      scene: string;
      version?: string;
      idempotencyKey?: string;
      entityRefs?: EntityRefs;
      materials?: Record<string, string>;
      inputText?: string;
      referenceSourceId?: string;
      createTrackingIssue?: boolean;
      autoOrchestrate?: boolean;
      auth?: EntityAuthContext;
    },
  ) {
    const reservation = await this.reserveIdempotency<Awaited<ReturnType<FlowEngine["readCase"]>>>(
      companyId,
      input.idempotencyKey,
      "start",
      {
        scene: input.scene,
        version: input.version ?? null,
        referenceSourceId: input.referenceSourceId ?? null,
        entityRefs: input.entityRefs ?? null,
        materials: input.materials ?? null,
        inputText: input.inputText ?? null,
      },
    );
    if (!reservation.reserved && reservation.replay) {
      return { ...reservation.replay, idempotentReplay: true };
    }
    const reservedKey = reservation.reserved ? reservation.key : undefined;
    const lockTimestamp = reservation.reserved ? reservation.lockTimestamp : undefined;
    let committedCase = false;

    try {
      // Crash recovery: if a prior worker created a case before dying and before committing
      // idempotency, resume that exact case instead of creating a duplicate!
      if (reservation.reserved && reservation.existingCaseId) {
        const existingRow = await this.loadCaseRow(companyId, reservation.existingCaseId);
        const existingSpec = await this.loadDefinitionSpec(companyId, existingRow.definitionId);
        committedCase = true;
        const resumed = await this.advanceDeterministic(
          companyId,
          existingRow.id,
          existingSpec,
          input.autoOrchestrate !== false,
        );
        await this.commitIdempotency(companyId, reservedKey, lockTimestamp, existingRow.id, resumed);
        return resumed;
      }

      const defRows = input.version
        ? await this.ctx.db.query<{
            id: string;
            scene: string;
            version: string;
            name: string;
            enabled: boolean;
            require_source: boolean;
            spec: unknown;
          }>(
            `SELECT id, scene, version, name, enabled, require_source, spec
             FROM ${table(this.ctx, "flow_definitions")}
             WHERE company_id = $1 AND scene = $2 AND version = $3`,
            [companyId, input.scene, input.version],
          )
        : await this.ctx.db.query<{
            id: string;
            scene: string;
            version: string;
            name: string;
            enabled: boolean;
            require_source: boolean;
            spec: unknown;
          }>(
            `SELECT id, scene, version, name, enabled, require_source, spec
             FROM ${table(this.ctx, "flow_definitions")}
             WHERE company_id = $1 AND scene = $2 AND enabled = true
             ORDER BY created_at DESC LIMIT 1`,
            [companyId, input.scene],
          );

      const defRow = defRows[0];
      if (!defRow) throw new Error(`No enabled flow definition found for scene "${input.scene}"`);
      if (!defRow.enabled) throw new Error(`Flow definition "${input.scene}@${defRow.version}" is disabled`);
      if (defRow.require_source && !input.referenceSourceId && !input.entityRefs) {
        throw new Error(`Flow "${input.scene}" requires an authorized referenceSourceId or entityRefs`);
      }

      const spec = asRecord<FlowDefinitionSpec>(defRow.spec, {
        scene: defRow.scene,
        name: defRow.name,
        steps: [],
      });
      const nowIso = new Date(this.now()).toISOString();
      const materials: Record<string, MaterialEntry> = {};
      const boundSources: Record<string, number> = {};

      if (input.entityRefs && this.entities) {
        const resolved = await this.entities.lookup(companyId, input.entityRefs, input.auth);
        for (const [k, v] of Object.entries(resolved.mergedAttributes)) {
          materials[k] = { value: v, origin: "entity", updatedAt: nowIso };
        }
        for (const [k, rev] of Object.entries(resolved.sourceRevs)) {
          materials[`__entity_rev_${k}`] = {
            value: String(rev),
            origin: "entity",
            sourceRev: rev,
            updatedAt: nowIso,
          };
        }
        for (const [srcId, rev] of Object.entries(resolved.sourceIds ?? {})) {
          boundSources[srcId] = rev;
        }
      }

      let referenceRev: number | null = null;
      if (input.referenceSourceId) {
        const srcRows = await this.ctx.db.query<{
          id: string;
          body: string;
          rev: number;
          lease_until_ms: string | number;
          review_required: boolean;
          grants: unknown;
        }>(
          `SELECT id, body, rev, lease_until_ms, review_required, grants
           FROM ${table(this.ctx, "feishu_sources")}
           WHERE company_id = $1 AND id = $2`,
          [companyId, input.referenceSourceId],
        );
        const src = srcRows[0];
        if (!src) throw new Error(`Reference Feishu source ${input.referenceSourceId} not found`);
        const srcGrants = asRecord<string[]>(src.grants, []);
        if (!callerMatchesGrants(input.auth, srcGrants)) {
          throw new Error(
            `Not authorized to use restricted reference source ${input.referenceSourceId}`,
          );
        }
        if (src.review_required) {
          throw new Error(
            "Reference source changed after lease expiry; acknowledge review before starting.",
          );
        }
        // Fail closed on lease_until_ms === 0 (revoked 403/404 or never synced) as well as expired leases!
        if (Number(src.lease_until_ms) <= this.now()) {
          throw new Error("Reference source lease has expired or been revoked; sync before starting.");
        }
        referenceRev = src.rev;
        boundSources[input.referenceSourceId] = src.rev;
        for (const [k, v] of Object.entries(parseStructuredText(src.body))) {
          materials[k] = { value: v, origin: "feishu", sourceRev: src.rev, updatedAt: nowIso };
        }
      }
      if (defRow.require_source && Object.keys(boundSources).length === 0) {
        throw new Error(
          `Flow "${input.scene}" requires an authorized referenceSourceId or resolvable entityRefs`,
        );
      }
      if (Object.keys(boundSources).length > 0) {
        materials.__bound_sources = {
          value: JSON.stringify(boundSources),
          origin: "feishu",
          updatedAt: nowIso,
        };
      }

      if (input.inputText) {
        for (const [k, v] of Object.entries(parseStructuredText(input.inputText))) {
          if (k.startsWith("__")) continue;
          materials[k] = { value: v, origin: "user", updatedAt: nowIso };
        }
      }
      if (input.materials) {
        for (const [k, v] of Object.entries(input.materials)) {
          const cleanKey = k.trim();
          const trimmed = v.trim();
          if (!cleanKey || cleanKey.startsWith("__") || !trimmed) continue;
          materials[cleanKey] = { value: trimmed, origin: "user", updatedAt: nowIso };
        }
      }

      const caseId = randomUUID();
      let linkedIssueId: string | null = null;
      const firstStep = spec.steps[0];
      const mappedInitialAgentId = firstStep
        ? await this.resolveRoleAgentId(companyId, firstStep.role)
        : null;
      if (
        input.createTrackingIssue ||
        (input.autoOrchestrate !== false && mappedInitialAgentId)
      ) {
        if (typeof this.ctx.issues?.create === "function") {
          const issue = await this.ctx.issues.create({
            companyId,
            title: `[流程] ${defRow.name} (${defRow.version})`,
            description: `由 Zhimai Org 插件创建的业务流程案例 ${caseId}（场景 ${defRow.scene}@${defRow.version}）。`,
            status: mappedInitialAgentId ? "in_progress" : "todo",
            priority: "medium",
            ...(mappedInitialAgentId ? { assigneeAgentId: mappedInitialAgentId } : {}),
            originKind: `plugin:${this.ctx.manifest.id}:flow_case`,
            originId: caseId,
          });
          linkedIssueId = issue.id;
        }
      }

      await this.ctx.db.execute(
        `INSERT INTO ${table(this.ctx, "flow_cases")}
         (id, company_id, definition_id, scene, definition_version, name, state, next_index,
          materials, step_outputs, proofs, reference_source_id, reference_rev, linked_issue_id, manual_transfer, message, rev)
         VALUES ($1, $2, $3, $4, $5, $6, 'need', 0, $7::jsonb, '{}'::jsonb, '[]'::jsonb, $8, $9, $10, false, '', 1)`,
        [
          caseId,
          companyId,
          defRow.id,
          defRow.scene,
          defRow.version,
          defRow.name,
          JSON.stringify(materials),
          input.referenceSourceId ?? null,
          referenceRev,
          linkedIssueId,
        ],
      );
      committedCase = true;
      await this.bindIdempotencyCase(companyId, reservedKey, lockTimestamp, caseId);

      const view = await this.advanceDeterministic(
        companyId,
        caseId,
        spec,
        input.autoOrchestrate !== false,
      );
      await this.commitIdempotency(companyId, reservedKey, lockTimestamp, caseId, view);
      await this.events?.emit(companyId, "flow.started", "flow_case", caseId, {
        scene: defRow.scene,
        state: view.case.state,
      });
      return view;
    } catch (err) {
      if (!committedCase) {
        await this.releaseIdempotency(companyId, reservedKey, lockTimestamp);
      }
      throw err;
    }
  }

  async readCase(companyId: string, caseId: string) {
    const row = await this.loadCaseRow(companyId, caseId);
    const spec = await this.loadDefinitionSpec(companyId, row.definitionId);
    const steps = await this.loadSteps(companyId, caseId);
    const currentStep =
      row.state === "done" || row.state === "stopped" ? null : spec.steps[row.nextIndex] ?? null;

    const draftContext =
      currentStep && currentStep.mode === "draft"
        ? buildSanitizedDraftContext(currentStep, row.materials, steps)
        : null;

    const latestHandoff =
      (steps
        .filter((s) => s.structuredOutput.handoff)
        .at(-1)?.structuredOutput.handoff as HandoffEnvelope | undefined) ?? null;

    return {
      case: row,
      currentStep: currentStep
        ? {
            index: row.nextIndex,
            code: currentStep.code,
            name: currentStep.name,
            mode: currentStep.mode,
            role: currentStep.role,
            roleName: currentStep.roleName,
            requiredFields: currentStep.requiredFields ?? [],
            options: currentStep.mode === "gate" ? currentStep.options ?? ["通过", "退回", "转人工"] : [],
            output: currentStep.output ?? "",
            check: currentStep.check ?? "",
          }
        : null,
      latestHandoff,
      draftContext,
      steps,
    };
  }

  async submitStep(
    companyId: string,
    input: {
      caseId: string;
      expectedRev: number;
      action: "supply" | "confirm" | "draft" | "stop";
      idempotencyKey?: string;
      expectedUpstreamHash?: string;
      materials?: Record<string, string>;
      inputText?: string;
      decision?: string;
      proof?: string;
      approvalId?: string;
      draftText?: string;
      caller?: FlowCallerContext;
    },
  ) {
    const reservation = await this.reserveIdempotency<Awaited<ReturnType<FlowEngine["readCase"]>>>(
      companyId,
      input.idempotencyKey,
      `submit:${input.action}`,
      {
        caseId: input.caseId,
        expectedRev: input.expectedRev,
        expectedUpstreamHash: input.expectedUpstreamHash ?? null,
        materials: input.materials ?? null,
        inputText: input.inputText ?? null,
        decision: input.decision ?? null,
        proof: input.proof ?? null,
        approvalId: input.approvalId ?? null,
        draftText: input.draftText ?? null,
      },
    );
    if (!reservation.reserved && reservation.replay) {
      return { ...reservation.replay, idempotentReplay: true };
    }
    const reservedKey = reservation.reserved ? reservation.key : undefined;
    const lockTimestamp = reservation.reserved ? reservation.lockTimestamp : undefined;
    let committedMutation = false;

    try {
      const row = await this.loadCaseRow(companyId, input.caseId);
      if (row.rev !== input.expectedRev) {
        throw new Error(`Revision conflict: expected ${input.expectedRev}, current ${row.rev}`);
      }
      if (row.state === "done" || row.state === "stopped") {
        throw new Error(`Case ${row.id} is already in terminal state "${row.state}"`);
      }

      const spec = await this.loadDefinitionSpec(companyId, row.definitionId);
      const nowIso = new Date(this.now()).toISOString();

      if (input.action === "stop") {
        await this.updateCaseOptimistic(row, { state: "stopped", message: "已停止流程派发。" });
        committedMutation = true;
        const view = await this.readCase(companyId, row.id);
        await this.commitIdempotency(companyId, reservedKey, lockTimestamp, row.id, view);
        await this.events?.emit(companyId, "flow.stopped", "flow_case", row.id, { scene: row.scene });
        return view;
      }

      if (input.expectedUpstreamHash) {
        const priorSteps = await this.loadSteps(companyId, row.id);
        const lastHandoff = priorSteps
          .filter((s) => s.structuredOutput.handoff)
          .at(-1)?.structuredOutput.handoff as HandoffEnvelope | undefined;
        if (!lastHandoff || lastHandoff.deliverableHash !== input.expectedUpstreamHash) {
          throw new Error(
            `Upstream handoff hash mismatch (expected ${input.expectedUpstreamHash}, actual ${lastHandoff?.deliverableHash ?? "none"})`,
          );
        }
      }

      const currentStep = spec.steps[row.nextIndex];
      if (!currentStep) throw new Error(`Invalid step index ${row.nextIndex} for case ${row.id}`);

      const nextMaterials: Record<string, MaterialEntry> = { ...row.materials };
      let suppliedCount = 0;
      if (input.inputText) {
        for (const [k, v] of Object.entries(parseStructuredText(input.inputText))) {
          if (k.startsWith("__")) continue;
          nextMaterials[k] = { value: v, origin: "user", stepCode: currentStep.code, updatedAt: nowIso };
          suppliedCount += 1;
        }
      }
      if (input.materials) {
        for (const [k, v] of Object.entries(input.materials)) {
          const cleanKey = k.trim();
          const trimmed = v.trim();
          if (!cleanKey || cleanKey.startsWith("__") || !trimmed) continue;
          nextMaterials[cleanKey] = {
            value: trimmed,
            origin: "user",
            stepCode: currentStep.code,
            updatedAt: nowIso,
          };
          suppliedCount += 1;
        }
      }

      if (input.action === "supply") {
        if (suppliedCount === 0) {
          throw new Error("Supply at least one structured material field (materials or key=value inputText).");
        }
        await this.assertBoundSourcesStillValid(companyId, row, input.caller);
        if (row.state !== "need") {
          throw new Error(`Step ${currentStep.code} is not awaiting material supply (state=${row.state})`);
        }
        await this.updateCaseOptimistic(row, { materials: nextMaterials, message: "" });
        committedMutation = true;
        const view = await this.advanceDeterministic(companyId, row.id, spec);
        await this.commitIdempotency(companyId, reservedKey, lockTimestamp, row.id, view);
        await this.events?.emit(companyId, "flow.materials_supplied", "flow_case", row.id, {
          stepCode: currentStep.code,
          nextState: view.case.state,
        });
        return view;
      }

      if (input.action === "confirm") {
        if (row.state !== "review" || currentStep.mode !== "gate") {
          throw new Error(`Step ${currentStep.code} is not awaiting gate confirmation (state=${row.state})`);
        }
        if (input.caller && !input.caller.isAdmin && currentStep.role && !callerHasRole(input.caller, currentStep.role)) {
          throw new Error(
            `Caller is not authorized to confirm step ${currentStep.code} owned by role "${currentStep.role}".`,
          );
        }
        await this.assertBoundSourcesStillValid(companyId, row, input.caller);
        const allowedOptions = currentStep.options ?? ["通过", "退回", "转人工"];
        const decision = (input.decision ?? "").trim();
        const proof = (input.proof ?? "").trim();
        if (!allowedOptions.includes(decision)) {
          throw new Error(`Decision must be one of: ${allowedOptions.join(", ")}`);
        }
        if (proof.length < 5 || proof.length > 2000) {
          throw new Error("Gate confirmation requires a verifiable proof note (5..2000 characters).");
        }
        const confirmProofLeak = detectSensitiveLeak(proof);
        if (confirmProofLeak) {
          throw new Error(
            `Confirmation proof rejected by sensitive data guard (${confirmProofLeak}). Remove secrets, raw amounts, or account IDs.`,
          );
        }

        let nextIndex = row.nextIndex + 1;
        let manualTransfer = false;
        let returnedForRework = false;
        const branchTarget = currentStep.branches?.[decision];
        if (branchTarget === "$manual" || decision === "转人工") {
          nextIndex = spec.steps.length;
          manualTransfer = true;
        } else if (branchTarget === "$end") {
          nextIndex = spec.steps.length;
        } else if (branchTarget) {
          const targetIdx = spec.steps.findIndex((s) => s.code === branchTarget);
          if (targetIdx < 0) {
            throw new Error(`Branch target "${branchTarget}" not found in flow definition`);
          }
          nextIndex = targetIdx;
        } else if (decision === "退回") {
          // Stage 3/5 fix: Gate rejection MUST rewind for rework instead of advancing forward!
          nextIndex = findRewindIndex(spec, row.nextIndex);
          returnedForRework = true;
        }

        const summary = returnedForRework
          ? `${currentStep.code} 人工核验退回修改`
          : `${currentStep.code} 人工核验：${decision}`;
        const handoff: HandoffEnvelope = {
          fromStep: currentStep.code,
          toStep: nextIndex < spec.steps.length ? spec.steps[nextIndex]!.code : null,
          roleKey: currentStep.role,
          kind: "confirmed",
          deliverableHash: computeHandoffHash(currentStep.code, summary, {
            decision,
            manualTransfer,
            returnedForRework,
          }),
          sanitizedSummary: summary,
          verifiedAt: nowIso,
        };

        const proofRecord: StepProof = {
          stepCode: currentStep.code,
          decision,
          proof,
          ...(input.approvalId ? { approvalId: input.approvalId } : {}),
          at: nowIso,
        };

        // CAS-first: commit case revision BEFORE appending step log so losing concurrent writes leave zero log pollution!
        await this.updateCaseOptimistic(row, {
          nextIndex,
          materials: nextMaterials,
          proofs: [...row.proofs, proofRecord],
          activeApprovalId: null,
          manualTransfer: manualTransfer ? true : row.manualTransfer,
          state: nextIndex >= spec.steps.length ? "done" : "need",
          message: manualTransfer
            ? "已转人工办理，不能直接作为自动业务交付签收。"
            : returnedForRework
              ? `${currentStep.code} 已退回至 ${spec.steps[nextIndex]!.code} 修改。`
              : "",
        });
        committedMutation = true;

        await this.appendStepLog(companyId, row.id, {
          stepIndex: row.nextIndex,
          stepCode: currentStep.code,
          roleKey: currentStep.role,
          kind: returnedForRework ? "review" : "confirmed",
          summary,
          structuredOutput: { decision, manualTransfer, returnedForRework, hasProof: true, handoff },
          approvalId: input.approvalId ?? null,
          runId: null,
        });

        // When rewinding onto a compute step, stay in `need` so operator/agent supplies corrected materials
        // rather than immediately re-evaluating stale materials back into the rejected gate.
        const rewindStep = returnedForRework ? spec.steps[nextIndex] : null;
        const view =
          nextIndex >= spec.steps.length
            ? await this.readCase(companyId, row.id)
            : rewindStep && rewindStep.mode === "compute"
              ? await this.readCase(companyId, row.id)
              : await this.advanceDeterministic(companyId, row.id, spec);
        await this.commitIdempotency(companyId, reservedKey, lockTimestamp, row.id, view);
        await this.events?.emit(
          companyId,
          returnedForRework ? "flow.step_returned" : "flow.step_confirmed",
          "flow_case",
          row.id,
          {
            stepCode: currentStep.code,
            decision,
            nextState: view.case.state,
          },
        );
        return view;
      }

      if (input.action === "draft") {
        if (row.state !== "draft_pending" || currentStep.mode !== "draft") {
          throw new Error(`Step ${currentStep.code} is not awaiting draft submission (state=${row.state})`);
        }
        if (input.caller && !input.caller.isAdmin && currentStep.role && !callerHasRole(input.caller, currentStep.role)) {
          throw new Error(
            `Caller is not authorized to submit draft for step ${currentStep.code} owned by role "${currentStep.role}".`,
          );
        }
        await this.assertBoundSourcesStillValid(companyId, row, input.caller);
        const draftText = (input.draftText ?? "").trim();
        if (!draftText || draftText.length > 4000) {
          throw new Error("draftText must be 1..4000 characters.");
        }
        const leak = detectSensitiveLeak(draftText);
        if (leak) {
          throw new Error(`Draft output rejected by sensitive data guard (${leak}). Remove secrets/raw amounts.`);
        }

        const nextIndex = row.nextIndex + 1;
        const handoff: HandoffEnvelope = {
          fromStep: currentStep.code,
          toStep: nextIndex < spec.steps.length ? spec.steps[nextIndex]!.code : null,
          roleKey: currentStep.role,
          kind: "draft",
          deliverableHash: computeHandoffHash(currentStep.code, draftText, {}),
          sanitizedSummary: draftText.slice(0, 400),
          verifiedAt: nowIso,
        };

        // CAS-first before appending step log!
        await this.updateCaseOptimistic(row, {
          nextIndex,
          materials: nextMaterials,
          state: nextIndex >= spec.steps.length ? "done" : "need",
          message: "",
        });
        committedMutation = true;

        await this.appendStepLog(companyId, row.id, {
          stepIndex: row.nextIndex,
          stepCode: currentStep.code,
          roleKey: currentStep.role,
          kind: "draft",
          summary: draftText,
          structuredOutput: { draftSummary: draftText.slice(0, 600), handoff },
          approvalId: null,
          runId: null,
        });

        const view =
          nextIndex >= spec.steps.length
            ? await this.readCase(companyId, row.id)
            : await this.advanceDeterministic(companyId, row.id, spec);
        await this.commitIdempotency(companyId, reservedKey, lockTimestamp, row.id, view);
        await this.events?.emit(companyId, "flow.step_drafted", "flow_case", row.id, {
          stepCode: currentStep.code,
          nextState: view.case.state,
        });
        return view;
      }

      throw new Error(`Unsupported action: ${String(input.action)}`);
    } catch (err) {
      if (!committedMutation) {
        await this.releaseIdempotency(companyId, reservedKey, lockTimestamp);
      }
      throw err;
    }
  }

  async decideDelivery(
    companyId: string,
    input: {
      caseId: string;
      expectedRev: number;
      decision: "accept" | "return";
      proof: string;
      actor?: string;
      idempotencyKey?: string;
      entityRefs?: EntityRefs;
      caller?: FlowCallerContext;
    },
  ) {
    const reservation = await this.reserveIdempotency<Awaited<ReturnType<FlowEngine["readCase"]>>>(
      companyId,
      input.idempotencyKey,
      `deliver:${input.decision}`,
      {
        caseId: input.caseId,
        expectedRev: input.expectedRev,
        decision: input.decision,
        proof: input.proof,
        actor: input.actor ?? null,
        entityRefs: input.entityRefs ?? null,
      },
    );
    if (!reservation.reserved && reservation.replay) {
      return { ...reservation.replay, idempotentReplay: true };
    }
    const reservedKey = reservation.reserved ? reservation.key : undefined;
    const lockTimestamp = reservation.reserved ? reservation.lockTimestamp : undefined;
    let committedMutation = false;

    try {
      const row = await this.loadCaseRow(companyId, input.caseId);
      if (row.rev !== input.expectedRev) {
        throw new Error(`Revision conflict: expected ${input.expectedRev}, current ${row.rev}`);
      }
      if (row.state !== "done") {
        throw new Error(`Only completed cases can be delivered (current state: ${row.state})`);
      }
      if (row.delivery) throw new Error("Delivery decision already recorded for this case.");

      const steps = await this.loadSteps(companyId, row.id);
      const lastStep = steps.at(-1);
      if (row.manualTransfer || lastStep?.structuredOutput.manualTransfer === true) {
        throw new Error("Manual-transfer branches cannot be accepted as automated flow delivery.");
      }
      const proof = input.proof.trim();
      if (proof.length < 5 || proof.length > 2000) {
        throw new Error("Delivery decision requires a verifiable proof note (5..2000 characters).");
      }
      const deliveryProofLeak = detectSensitiveLeak(proof);
      if (deliveryProofLeak) {
        throw new Error(
          `Delivery proof rejected by sensitive data guard (${deliveryProofLeak}). Remove secrets, raw amounts, or account IDs.`,
        );
      }

      const nowIso = new Date(this.now()).toISOString();

      // P2 #15 fix: Returning a delivery reopens the case for rework instead of deadlocking in `done`!
      if (input.decision === "return") {
        const spec = await this.loadDefinitionSpec(companyId, row.definitionId);
        const rewindIndex = findRewindIndex(spec, spec.steps.length);
        const returnProof: StepProof = {
          stepCode: "DELIVERY",
          decision: "return",
          proof,
          at: nowIso,
        };
        await this.updateCaseOptimistic(row, {
          nextIndex: rewindIndex,
          state: "need",
          delivery: null,
          proofs: [...row.proofs, returnProof],
          message: `交付验收已退回至 ${spec.steps[rewindIndex]!.code} 修改。`,
        });
        committedMutation = true;

        await this.appendStepLog(companyId, row.id, {
          stepIndex: rewindIndex,
          stepCode: "DELIVERY",
          roleKey: "org",
          kind: "review",
          summary: `交付验收退回至 ${spec.steps[rewindIndex]!.code} 修改`,
          structuredOutput: { decision: "return", rewindTo: spec.steps[rewindIndex]!.code },
          approvalId: null,
          runId: null,
        });

        await this.ctx.activity.log({
          companyId,
          message: `Flow case ${row.id} delivery returned to ${spec.steps[rewindIndex]!.code}`,
          entityType: "plugin_flow_case",
          entityId: row.id,
          metadata: { decision: "return", scene: row.scene, rewindIndex },
        });
        await this.events?.emit(companyId, "flow.delivery_returned", "flow_case", row.id, {
          scene: row.scene,
          rewindTo: spec.steps[rewindIndex]!.code,
        });

        const rewindStep = spec.steps[rewindIndex]!;
        const view =
          rewindStep.mode === "compute"
            ? await this.readCase(companyId, row.id)
            : await this.advanceDeterministic(companyId, row.id, spec);
        await this.commitIdempotency(companyId, reservedKey, lockTimestamp, row.id, view);
        return view;
      }

      // CAS-first on `accept` BEFORE recording decision memory so losing concurrent calls NEVER duplicate memories!
      await this.assertBoundSourcesStillValid(companyId, row, input.caller);
      const proofLeak = detectSensitiveLeak(proof);
      if (proofLeak) {
        throw new Error(
          `Delivery proof rejected by sensitive data guard (${proofLeak}). Remove secrets, raw amounts, or account IDs.`,
        );
      }

      let verifiedActor: string;
      if (input.caller && !input.caller.isAdmin) {
        const boundIdentity =
          input.caller.userId?.trim() ||
          (input.caller.agentId?.trim() ? `agent:${input.caller.agentId.trim()}` : "");
        if (!boundIdentity) {
          throw new Error("Verified caller identity is required to accept delivery.");
        }
        verifiedActor = boundIdentity;
      } else {
        verifiedActor = input.actor?.trim() || input.caller?.userId?.trim() || "operator";
      }
      const memoryId = this.memories ? randomUUID() : undefined;
      const delivery: FlowDelivery = {
        decision: "accept",
        proof,
        actor: verifiedActor,
        at: nowIso,
        rev: row.rev + 1,
        ...(memoryId ? { memoryId } : {}),
      };
      await this.updateCaseOptimistic(row, {
        delivery,
        activeApprovalId: null,
        message: "已确认验收交付并沉淀决策记忆。",
      });
      committedMutation = true;
      if (row.linkedIssueId && typeof this.ctx.issues?.update === "function") {
        try {
          await this.ctx.issues.update(row.linkedIssueId, { status: "done" }, companyId);
        } catch {
          // Best-effort tracking issue closure.
        }
      }

      if (this.memories && memoryId) {
        const stepHighlights = steps
          .filter((s) => s.kind === "checked" || s.kind === "confirmed" || s.kind === "draft")
          .map((s) => {
            const handoff = s.structuredOutput.handoff as HandoffEnvelope | undefined;
            const rawSummary = handoff?.sanitizedSummary ?? s.summary.slice(0, 120);
            const safeSummary = detectSensitiveLeak(rawSummary)
              ? `${s.stepCode} 已核验（敏感数值保留于本地账本）`
              : rawSummary;
            return `${s.stepCode}: ${safeSummary}`;
          })
          .slice(-6)
          .join(" | ");
        const sourceRevs: Record<string, number> = {};
        if (row.referenceSourceId && row.referenceRev != null) {
          sourceRevs[row.referenceSourceId] = row.referenceRev;
        }
        await this.memories.record(companyId, {
          id: memoryId,
          scene: row.scene,
          caseId: row.id,
          roleKey: lastStep?.roleKey ?? "org",
          entityRefs: input.entityRefs ?? {},
          summary: `[${row.name}] 正式交付已验收：${proof}`,
          rationale: stepHighlights,
          sourceRevs,
        });
      }

      await this.ctx.activity.log({
        companyId,
        message: `Flow case ${row.id} delivery accept`,
        entityType: "plugin_flow_case",
        entityId: row.id,
        metadata: { decision: "accept", scene: row.scene, memoryId },
      });
      await this.events?.emit(companyId, "flow.delivered", "flow_case", row.id, {
        scene: row.scene,
        decision: "accept",
        memoryId,
      });

      const view = await this.readCase(companyId, row.id);
      await this.commitIdempotency(companyId, reservedKey, lockTimestamp, row.id, view);
      return view;
    } catch (err) {
      if (!committedMutation) {
        await this.releaseIdempotency(companyId, reservedKey, lockTimestamp);
      }
      throw err;
    }
  }

  private async advanceDeterministic(
    companyId: string,
    caseId: string,
    spec: FlowDefinitionSpec,
    autoOrchestrate = true,
  ) {
    let row = await this.loadCaseRow(companyId, caseId);

    while (row.nextIndex < spec.steps.length) {
      const step = spec.steps[row.nextIndex]!;
      const flatMaterials = Object.fromEntries(
        Object.entries(row.materials).map(([k, v]) => [k, v.value]),
      );

      if (step.requiredFields && step.requiredFields.length > 0) {
        const missing = step.requiredFields.filter((k) => !flatMaterials[k]?.trim());
        if (missing.length > 0) {
          await this.updateCaseOptimistic(row, {
            state: "need",
            message: `${step.code} 需要补充 ${missing.join("、")}（每行填写 字段=值）。`,
          });
          return this.readCase(companyId, caseId);
        }
      }

      if (step.mode === "compute") {
        const outcome = this.calculators.evaluate(
          step.calculatorPack,
          step.code,
          flatMaterials,
          row.stepOutputs,
        );
        if (outcome.kind === "need") {
          await this.updateCaseOptimistic(row, {
            state: "need",
            message: `${step.code} ${outcome.text}`,
          });
          return this.readCase(companyId, caseId);
        }
        const nextIndex = row.nextIndex + 1;
        const draftSummary = outcome.draftSummary ?? `${step.code} 核算完成`;
        const handoff: HandoffEnvelope = {
          fromStep: step.code,
          toStep: nextIndex < spec.steps.length ? spec.steps[nextIndex]!.code : null,
          roleKey: step.role,
          kind: "checked",
          deliverableHash: computeHandoffHash(step.code, outcome.text, outcome.outputs ?? {}),
          sanitizedSummary: draftSummary,
          verifiedAt: new Date(this.now()).toISOString(),
        };
        const nextOutputs = {
          ...row.stepOutputs,
          [step.code]: outcome.outputs ?? {},
        };
        // CAS-first before appending compute step log!
        await this.updateCaseOptimistic(row, {
          nextIndex,
          stepOutputs: nextOutputs,
          state: nextIndex >= spec.steps.length ? "done" : "need",
          message: "",
        });
        await this.appendStepLog(companyId, row.id, {
          stepIndex: row.nextIndex,
          stepCode: step.code,
          roleKey: step.role,
          kind: "checked",
          summary: outcome.text,
          structuredOutput: {
            outputs: outcome.outputs ?? {},
            draftSummary,
            handoff,
          },
          approvalId: null,
          runId: null,
        });
        row = await this.loadCaseRow(companyId, caseId);
        continue;
      }

      if (step.mode === "gate") {
        const gatePrompt = [step.output, step.check].filter(Boolean).join(" · ") || step.name;
        await this.updateCaseOptimistic(row, {
          state: "review",
          message: `${step.code} 待人工核验：${gatePrompt}`,
        });
        if (autoOrchestrate) {
          await this.orchestrateGateConfirmation(companyId, caseId, step, gatePrompt);
        }
        return this.readCase(companyId, caseId);
      }

      if (step.mode === "draft") {
        await this.updateCaseOptimistic(row, {
          state: "draft_pending",
          message: `${step.code} 待起草（请调用 zhimai_flow_read 获取脱敏上下文，生成草稿后调用 zhimai_flow_submit action=draft）。`,
        });
        if (autoOrchestrate) {
          await this.orchestrateDraftWakeup(companyId, caseId, step);
        }
        return this.readCase(companyId, caseId);
      }
    }

    if (row.state !== "done") {
      await this.updateCaseOptimistic(row, { state: "done", message: "流程步骤已全部完成，待验收。" });
    }
    return this.readCase(companyId, caseId);
  }

  private async resolveRoleAgentId(companyId: string, roleKey: string): Promise<string | null> {
    try {
      const rows = await this.ctx.db.query<{ agent_id: string | null }>(
        `SELECT agent_id FROM ${table(this.ctx, "org_identities")}
         WHERE company_id = $1 AND role_key = $2 AND status = 'active'`,
        [companyId, roleKey],
      );
      return rows[0]?.agent_id ? String(rows[0].agent_id) : null;
    } catch {
      return null;
    }
  }

  private async ensureTrackingIssue(
    companyId: string,
    row: FlowCaseRecord,
    assigneeAgentId: string | null,
  ): Promise<string | null> {
    if (row.linkedIssueId) return row.linkedIssueId;
    if (typeof this.ctx.issues?.create !== "function") return null;
    try {
      const created = await this.ctx.issues.create({
        companyId,
        title: `[流程] ${row.name} (${row.definitionVersion})`,
        description: `由 @zhimai/plugin-org 自动编排的业务流程案例 ${row.id}（场景 ${row.scene}@${row.definitionVersion}）。`,
        status: assigneeAgentId ? "in_progress" : "todo",
        priority: "medium",
        ...(assigneeAgentId ? { assigneeAgentId } : {}),
        originKind: `plugin:${this.ctx.manifest.id}:flow_case`,
        originId: row.id,
      });
      const updated = await this.ctx.db.execute(
        `UPDATE ${table(this.ctx, "flow_cases")}
         SET linked_issue_id = $1, updated_at = now()
         WHERE company_id = $2 AND id = $3 AND linked_issue_id IS NULL`,
        [created.id, companyId, row.id],
      );
      if (updated.rowCount === 1) {
        return created.id;
      }
      const winner = await this.loadCaseRow(companyId, row.id);
      return winner.linkedIssueId ?? created.id;
    } catch {
      return null;
    }
  }

  /**
   * Invariant #2 ("客户端关闭，业务流程仍能推进"):
   * When a flow lands on a `draft` step whose role maps to a company-owned AI agent
   * (`org_identities.agent_id`), assign the tracking issue, post a STRICTLY DESENSITIZED
   * draft prompt comment, and wake the agent server-side via `ctx.issues.requestWakeup`.
   */
  private async orchestrateDraftWakeup(
    companyId: string,
    caseId: string,
    step: FlowStepSpec,
  ): Promise<void> {
    const agentId = await this.resolveRoleAgentId(companyId, step.role);
    const row = await this.loadCaseRow(companyId, caseId);
    if (!agentId && !row.linkedIssueId) return;
    const issueId = await this.ensureTrackingIssue(companyId, row, agentId);
    if (!issueId) return;

    try {
      if (agentId && typeof this.ctx.issues?.update === "function") {
        await this.ctx.issues.update(
          issueId,
          { assigneeAgentId: agentId, status: "in_progress" },
          companyId,
        );
      }
      if (typeof this.ctx.issues?.createComment === "function") {
        const steps = await this.loadSteps(companyId, caseId);
        const safeCtx = buildSanitizedDraftContext(step, row.materials, steps);
        const safeKeys = Object.keys(safeCtx.allowedMaterials);
        const comment = [
          `[自动派发] 案例 \`${row.id}\`（rev=${row.rev}）已进入起草节点 **${step.code} ${step.name}**（责任岗位：${step.roleName} / \`${step.role}\`）。`,
          `可用脱敏字段：${safeKeys.length > 0 ? safeKeys.join("、") : "（见 zhimai_flow_read）"}`,
          `请调用 \`zhimai_flow_read\` 获取脱敏上下文，完成后调用 \`zhimai_flow_submit\`（\`action="draft"\`, \`expectedRev=${row.rev}\`）。`,
        ].join("\n");
        await this.ctx.issues.createComment(issueId, comment, companyId);
      }
      if (agentId && typeof this.ctx.issues?.requestWakeup === "function") {
        await this.ctx.issues.requestWakeup(issueId, companyId, {
          reason: "flow_draft_pending",
          contextSource: this.ctx.manifest.id,
          idempotencyKey: `wake:${row.id}:${step.code}:${row.rev}`,
        });
        await this.events?.emit(companyId, "flow.agent_woken", "flow_case", row.id, {
          stepCode: step.code,
          roleKey: step.role,
          agentId,
          issueId,
        });
      }
    } catch {
      // Best-effort orchestration: persisted flow state remains authoritative.
    }
  }

  /**
   * When a flow lands on a `gate` step and has a tracking issue, create a native Paperclip
   * confirmation card (`requestConfirmation`) and persist its ID in `active_approval_id`.
   */
  private async orchestrateGateConfirmation(
    companyId: string,
    caseId: string,
    step: FlowStepSpec,
    gatePrompt: string,
  ): Promise<void> {
    const row = await this.loadCaseRow(companyId, caseId);
    const issueId =
      row.linkedIssueId ??
      (typeof this.ctx.issues?.requestConfirmation === "function"
        ? await this.ensureTrackingIssue(companyId, row, null)
        : null);
    if (!issueId) return;
    try {
      if (typeof this.ctx.issues?.update === "function") {
        await this.ctx.issues.update(issueId, { status: "in_review" }, companyId);
      }
      if (typeof this.ctx.issues?.requestConfirmation === "function") {
        const options = step.options ?? ["通过", "退回", "转人工"];
        const card = await this.ctx.issues.requestConfirmation(
          issueId,
          {
            title: `[核验] ${row.name} · ${step.code} ${step.name}`,
            summary: gatePrompt.slice(0, 900),
            idempotencyKey: `gate:${row.id}:${step.code}:${row.rev}`,
            payload: {
              version: 1,
              prompt: `请核验节点 ${step.code}（${step.name}），并填写可追溯核验凭证后提交（可选：${options.join(" / ")}）。`,
              acceptLabel: options[0] ?? "通过",
              rejectLabel: options.includes("退回") ? "退回" : "拒绝",
              rejectRequiresReason: true,
              detailsMarkdown: `案例 ID：\`${row.id}\` | 场景：\`${row.scene}@${row.definitionVersion}\` | 责任岗位：${step.roleName} (\`${step.role}\`)`,
            },
          },
          companyId,
        );
        if (card?.id) {
          const updated = await this.ctx.db.execute(
            `UPDATE ${table(this.ctx, "flow_cases")}
             SET active_approval_id = $1, updated_at = now()
             WHERE company_id = $2 AND id = $3 AND rev = $4 AND state = 'review'`,
            [card.id, companyId, row.id, row.rev],
          );
          if (updated.rowCount === 1) {
            await this.events?.emit(companyId, "flow.confirmation_requested", "flow_case", row.id, {
              stepCode: step.code,
              issueId,
              confirmationId: card.id,
            });
          }
        }
      }
    } catch {
      // Best-effort confirmation card creation.
    }
  }

  private async assertBoundSourcesStillValid(
    companyId: string,
    row: FlowCaseRecord,
    caller?: FlowCallerContext,
  ): Promise<void> {
    const bound: Record<string, number | null> = {};
    if (row.referenceSourceId) {
      bound[row.referenceSourceId] = row.referenceRev;
    }
    const rawBound = row.materials.__bound_sources?.value;
    if (rawBound) {
      try {
        const parsed = JSON.parse(rawBound) as Record<string, unknown>;
        for (const [srcId, rev] of Object.entries(parsed)) {
          if (typeof srcId === "string" && srcId.trim()) {
            bound[srcId] = typeof rev === "number" ? rev : null;
          }
        }
      } catch {
        // Ignore malformed legacy metadata
      }
    }

    for (const [sourceId, expectedRev] of Object.entries(bound)) {
      const rows = await this.ctx.db.query<{
        rev: number;
        lease_until_ms: string | number;
        review_required: boolean;
        grants: unknown;
      }>(
        `SELECT rev, lease_until_ms, review_required, grants FROM ${table(this.ctx, "feishu_sources")}
         WHERE company_id = $1 AND id = $2`,
        [companyId, sourceId],
      );
      const src = rows[0];
      if (!src) {
        throw new Error(`Reference Feishu source ${sourceId} was deleted; cannot advance case.`);
      }
      if (src.review_required) {
        throw new Error(
          `Reference Feishu source ${sourceId} changed after lease expiry; admin must acknowledge review before advancing.`,
        );
      }
      if (Number(src.lease_until_ms) <= this.now()) {
        throw new Error(
          `Reference Feishu source ${sourceId} was revoked or expired mid-flight; re-sync before advancing.`,
        );
      }
      if (expectedRev != null && Number(src.rev) !== expectedRev) {
        throw new Error(
          `Reference Feishu source ${sourceId} changed mid-flight (case bound to rev ${expectedRev}, live rev ${src.rev}); refresh case materials before advancing.`,
        );
      }
      const srcGrants = asRecord<string[]>(src.grants, []);
      if (caller && !callerMatchesGrants(caller, srcGrants)) {
        throw new Error(
          `Caller is no longer authorized for restricted Feishu source ${sourceId} bound to this case.`,
        );
      }
    }
  }

  private async loadCaseRow(companyId: string, caseId: string): Promise<FlowCaseRecord> {
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${table(this.ctx, "flow_cases")} WHERE company_id = $1 AND id = $2`,
      [companyId, caseId],
    );
    if (!rows[0]) throw new Error(`Flow case ${caseId} not found`);
    return mapCaseRow(rows[0]);
  }

  private async loadDefinitionSpec(companyId: string, definitionId: string): Promise<FlowDefinitionSpec> {
    const rows = await this.ctx.db.query<{ spec: unknown }>(
      `SELECT spec FROM ${table(this.ctx, "flow_definitions")} WHERE company_id = $1 AND id = $2`,
      [companyId, definitionId],
    );
    if (!rows[0]) throw new Error(`Flow definition ${definitionId} not found`);
    return asRecord<FlowDefinitionSpec>(rows[0].spec, { scene: "", name: "", steps: [] });
  }

  private async loadSteps(companyId: string, caseId: string): Promise<FlowStepLog[]> {
    // Chronological order via step_seq so backward branches never corrupt steps.at(-1)!
    const rows = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT id, step_index, step_code, role_key, kind, summary, structured_output, approval_id, run_id, created_at
       FROM ${table(this.ctx, "flow_steps")}
       WHERE company_id = $1 AND case_id = $2
       ORDER BY step_seq ASC, created_at ASC`,
      [companyId, caseId],
    );
    return rows.map((r) => ({
      id: String(r.id),
      stepIndex: Number(r.step_index),
      stepCode: String(r.step_code),
      roleKey: String(r.role_key),
      kind: String(r.kind) as FlowStepLog["kind"],
      summary: String(r.summary),
      structuredOutput: asRecord<Record<string, unknown>>(r.structured_output, {}),
      approvalId: r.approval_id ? String(r.approval_id) : null,
      runId: r.run_id ? String(r.run_id) : null,
      createdAt: String(r.created_at),
    }));
  }

  private async appendStepLog(
    companyId: string,
    caseId: string,
    entry: Omit<FlowStepLog, "id" | "createdAt">,
  ): Promise<void> {
    await this.ctx.db.execute(
      `INSERT INTO ${table(this.ctx, "flow_steps")}
       (id, company_id, case_id, step_index, step_code, role_key, kind, summary, structured_output, approval_id, run_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
      [
        randomUUID(),
        companyId,
        caseId,
        entry.stepIndex,
        entry.stepCode,
        entry.roleKey,
        entry.kind,
        entry.summary,
        JSON.stringify(entry.structuredOutput),
        entry.approvalId,
        entry.runId,
      ],
    );
  }

  private async updateCaseOptimistic(
    current: FlowCaseRecord,
    patch: Partial<
      Pick<
        FlowCaseRecord,
        | "state"
        | "nextIndex"
        | "materials"
        | "stepOutputs"
        | "proofs"
        | "activeApprovalId"
        | "manualTransfer"
        | "delivery"
        | "message"
      >
    >,
  ): Promise<void> {
    const result = await this.ctx.db.execute(
      `UPDATE ${table(this.ctx, "flow_cases")}
       SET state = $1,
           next_index = $2,
           materials = $3::jsonb,
           step_outputs = $4::jsonb,
           proofs = $5::jsonb,
           active_approval_id = $6,
           manual_transfer = $7,
           delivery = $8::jsonb,
           message = $9,
           rev = rev + 1,
           updated_at = now()
       WHERE company_id = $10 AND id = $11 AND rev = $12`,
      [
        patch.state ?? current.state,
        patch.nextIndex ?? current.nextIndex,
        JSON.stringify(patch.materials ?? current.materials),
        JSON.stringify(patch.stepOutputs ?? current.stepOutputs),
        JSON.stringify(patch.proofs ?? current.proofs),
        patch.activeApprovalId !== undefined ? patch.activeApprovalId : current.activeApprovalId,
        patch.manualTransfer !== undefined ? patch.manualTransfer : current.manualTransfer,
        patch.delivery !== undefined
          ? patch.delivery
            ? JSON.stringify(patch.delivery)
            : null
          : current.delivery
            ? JSON.stringify(current.delivery)
            : null,
        patch.message !== undefined ? patch.message : current.message,
        current.companyId,
        current.id,
        current.rev,
      ],
    );
    if (result.rowCount !== 1) {
      throw new Error(`Concurrent update detected on flow case ${current.id}; refresh and retry.`);
    }
  }
}
