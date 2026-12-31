import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PluginContext, PluginDatabaseWrite } from "@paperclipai/plugin-sdk";
import { CalculatorRegistry, parseStructuredText } from "./calculators.js";
import { selectRdSkills, type RdSkill } from "./rd-skills.mjs";
import type { BusinessEntityStore, EntityAuthContext, EntityRefs } from "../entities/store.js";
import type { DecisionMemoryStore } from "../memory/decisions.js";
import type { CompanyEventStream } from "../events/stream.js";
import { GanglionRegistry, hasGanglionPrefix, isGanglion, latestDefinitions, type Ganglion, type GanglionView } from "./ganglion.js";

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
  ganglion?: Ganglion;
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
  ganglion?: GanglionView;
  revisionNote?: string;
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
    selectedSkills?: RdSkill[];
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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PENDING_LOCK_TTL_MS = 5 * 60_000;

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function stableHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function detectCredentialLeak(text: string): string | null {
  const value = text.normalize("NFKC");
  if (/(?:密码|密钥|口令|\b(?:password|api[_ -]?key|access[_ -]?token|app[_ -]?secret))\s*[:=]\s*\S+/i.test(value)) {
    return "credential";
  }
  if (/-----BEGIN (?:\w+ )?PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{20,}/.test(value)) return "private_key";
  if (/\bAKIA[0-9A-Z]{16}\b/.test(value)) return "aws_access_key";
  if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/.test(value))
    return "github_token";
  if (/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/.test(value)) return "slack_token";
  if (/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(value)) return "jwt";
  if (/\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis):\/\/\S+/i.test(value)) return "db_uri";
  if (/\bcli_[a-f0-9]{16,}\b/i.test(value)) return "feishu_app_id";
  return null;
}

export function detectSensitiveLeak(text: string): string | null {
  const credentials = detectCredentialLeak(text);
  if (credentials) return credentials;
  const value = text.normalize("NFKC");
  if (
    /(?:银行卡号|身份证号|手机号|联系电话|收款账户|请求账户|到账账户|账户|充值流水|入账凭证|回单号|支付单号|退款号|请求单号|回执原单号|回执支付单号|回执退款号)\s*[:=：＝]\s*\S+/.test(
      value,
    )
  )
    return "pii_or_account";
  if (/\b\d{16,19}\b/.test(value)) return "bank_card_or_id";
  if (/(?<![0-9A-Za-z])1[3-9]\d{9}(?![0-9A-Za-z])/.test(value)) return "phone_number";
  if (/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.test(value)) return "email";
  if (/[¥￥$€£]\s*\d|(?:RMB|USD|CNY)\s*\d/i.test(value)) return "raw_currency";
  if (/[分元]\s*[:=：＝]\s*[-+]?\d/.test(value)) return "raw_amount_field";
  if (/(?:实付|退款|毛利|金额|余额|费用|消耗|成交额|账实相差|差额)\s*[:=：＝]?\s*-?\d+(?:\.\d+)?\s*(?:分|元|万|千)?/.test(value))
    return "raw_amount_text";
  return null;
}

export type FlowCallerContext = {
  userId?: string;
  verifiedBoard?: boolean;
  issueId?: string;
  agentId?: string;
  runId?: string;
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
    ...(view.ganglion ? { ganglion: view.ganglion } : {}),
    ...(view.revisionNote ? { revisionNote: view.revisionNote } : {}),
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
    const allowedOptions = step.options && step.options.length > 0 ? new Set(step.options) : null;
    for (const [decision, target] of Object.entries(step.branches)) {
      if (allowedOptions && !allowedOptions.has(decision)) {
        throw new Error(
          `Step ${step.code} branch "${decision}" is not listed in step.options in scene ${raw.scene}`,
        );
      }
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

function selectDraftSkills(
  row: Pick<FlowCaseRecord, "scene" | "state">,
  step: FlowStepSpec,
  safeCtx: ReturnType<typeof buildSanitizedDraftContext>,
) {
  if (row.state !== "draft_pending" || step.mode !== "draft") return [];
  return selectRdSkills({
    scene: row.scene,
    step: step.code,
    role: step.role,
    skill: step.skill,
    text: safeCtx.allowedMaterials["需求"],
  });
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
  /** Injected by the authenticated directory host, never accepted from a tool / request. */
  directory?: {
    lock: (company: string, actor: string) => PluginDatabaseWrite;
    mayDeliver: (row: FlowCaseRecord, actor: string, decision: "accept" | "return") => boolean;
  };
  calculators?: CalculatorRegistry;
  entities?: BusinessEntityStore;
  memories?: DecisionMemoryStore;
  events?: CompanyEventStream;
  now?: () => number;
};

type FlowReservation =
  | { reserved: false }
  | { reserved: true; key: string; lockTimestamp: string };

type CaseChange = {
  row: FlowCaseRecord;
  writes: PluginDatabaseWrite[];
  addedSteps: FlowStepLog[];
};

function beginChange(row: FlowCaseRecord): CaseChange {
  return { row, writes: [], addedSteps: [] };
}

export class FlowEngine {
  readonly ganglions: GanglionRegistry;
  private readonly calculators: CalculatorRegistry;
  private readonly entities?: BusinessEntityStore;
  private readonly memories?: DecisionMemoryStore;
  private readonly events?: CompanyEventStream;
  private readonly now: () => number;

  private readonly directory?: FlowEngineDeps["directory"];
  constructor(private readonly ctx: PluginContext, deps: FlowEngineDeps = {}) {
    this.directory = deps.directory;
    this.ganglions = new GanglionRegistry(ctx, detectSensitiveLeak, deps.events, deps.directory?.lock);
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

  // All local consequences of one request, including any consecutive calculator
  // steps, are prepared before the host opens its transaction. No worker RPC is
  // made while the host holds database locks.
  private async commitChange(
    change: CaseChange,
    spec: FlowDefinitionSpec,
    reservation: FlowReservation,
    { advance = true, orchestrate = true } = {},
  ) {
    if (advance) this.advanceDeterministic(change, spec);
    const { row, writes, addedSteps } = change;
    const { companyId, id } = row;
    if (reservation.reserved) {
      const existing = await this.loadSteps(companyId, id);
      const snapshot = this.caseView(row, spec, [...existing, ...addedSteps]);
      // Matching the lease prevents a stale worker from committing after takeover.
      writes.push({
        sql: `UPDATE ${table(this.ctx, "flow_idempotency")}
              SET case_id = $1, status = 'completed', result = $2::jsonb
              WHERE company_id = $3 AND idempotency_key = $4 AND status = 'pending' AND created_at = $5::timestamptz`,
        params: [id, JSON.stringify(snapshot), companyId, reservation.key, reservation.lockTimestamp],
      });
    }
    await this.ctx.db.executeAtomic(writes);

    // Request the next card or wake the next agent only after the local commit.
    const step = spec.steps[row.nextIndex];
    if (orchestrate && advance && step && !row.materials.__directoryRoute) {
      if (row.state === "review") {
        const prompt = [step.output, step.check].filter(Boolean).join(" · ") || step.name;
        await this.orchestrateGateConfirmation(companyId, id, step, prompt);
      } else if (row.state === "draft_pending") {
        await this.orchestrateDraftWakeup(companyId, id, step);
      }
    }
    return this.readCase(companyId, id);
  }

  private async replayCase(
    companyId: string,
    snapshot: Awaited<ReturnType<FlowEngine["readCase"]>>,
    caller?: FlowCallerContext,
  ) {
    // Idempotency snapshots can contain allowed draft fields. Check the original
    // binding against current access before returning any cached content.
    await this.assertBoundSourcesStillValid(companyId, snapshot.case, caller);
    // The host can attach the card after the transaction. Never replace an older
    // response with a later revision that was not part of the original request.
    const row = await this.loadCaseRow(companyId, snapshot.case.id);
    return {
      ...snapshot,
      case: row.rev === snapshot.case.rev ? row : snapshot.case,
      idempotentReplay: true as const,
    };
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
      if (hasGanglionPrefix(clean.scene) || p.ganglion !== undefined) {
        throw new Error("神经节必须通过管理员的 ganglion-save 操作管理。");
      }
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
        // JSONB can reorder object keys. Compare JSON values while keeping array order significant.
        const prev = asRecord<FlowDefinitionSpec | null>(existing[0]!.spec, null);
        if (isDeepStrictEqual(prev, JSON.parse(JSON.stringify(def)))) {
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

  async toggleDefinition(
    companyId: string,
    definitionId: string,
    patch: { enabled?: boolean; requireSource?: boolean },
  ): Promise<{ id: string; scene: string; version: string; enabled: boolean; requireSource: boolean; rev: number }> {
    const rows = await this.ctx.db.query<{
      id: string;
      scene: string;
      version: string;
      enabled: boolean;
      require_source: boolean;
      rev: number;
    }>(
      `SELECT id, scene, version, enabled, require_source, rev
       FROM ${table(this.ctx, "flow_definitions")}
       WHERE company_id = $1 AND id = $2`,
      [companyId, definitionId],
    );
    const current = rows[0];
    if (!current) throw new Error(`Flow definition ${definitionId} not found`);
    const nextEnabled = typeof patch.enabled === "boolean" ? patch.enabled : Boolean(current.enabled);
    const nextRequireSource =
      typeof patch.requireSource === "boolean" ? patch.requireSource : Boolean(current.require_source);
    if (isGanglion(current.scene)) {
      await this.ganglions.checkToggle(companyId, current.scene, definitionId, nextEnabled);
    }
    const updated = await this.ctx.db.execute(
      `UPDATE ${table(this.ctx, "flow_definitions")}
       SET enabled = $1, require_source = $2, rev = rev + 1, updated_at = now()
       WHERE company_id = $3 AND id = $4 AND rev = $5`,
      [nextEnabled, nextRequireSource, companyId, definitionId, current.rev],
    );
    if (updated.rowCount !== 1) {
      throw new Error(`Concurrent update on flow definition ${definitionId}; retry.`);
    }
    await this.events?.emit(companyId, "flow.definition_updated", "flow_definition", definitionId, {
      scene: current.scene,
      version: current.version,
      enabled: nextEnabled,
      requireSource: nextRequireSource,
    });
    return {
      id: current.id,
      scene: current.scene,
      version: current.version,
      enabled: nextEnabled,
      requireSource: nextRequireSource,
      rev: Number(current.rev) + 1,
    };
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
      definitions: latestDefinitions(definitions).map((d) => {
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
          ...(spec.ganglion ? { ganglion: spec.ganglion } : {}),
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
      boardUserId?: string;
    },
  ) {
    if (hasGanglionPrefix(input.scene) && !input.boardUserId) throw new Error("仅允许已验证的用户发起神经节任务。");
    const reservation = await this.reserveIdempotency<Awaited<ReturnType<FlowEngine["readCase"]>>>(
      companyId,
      input.idempotencyKey,
      "start",
      {
        scene: input.scene,
        ...(isGanglion(input.scene) ? { boardUserId: input.boardUserId } : {}),
        version: input.version ?? null,
        referenceSourceId: input.referenceSourceId ?? null,
        entityRefs: input.entityRefs ?? null,
        materials: input.materials ?? null,
        inputText: input.inputText ?? null,
      },
    );
    if (!reservation.reserved && reservation.replay) {
      return this.replayCase(companyId, reservation.replay, input.auth);
    }
    const reservedKey = reservation.reserved ? reservation.key : undefined;
    const lockTimestamp = reservation.reserved ? reservation.lockTimestamp : undefined;
    let committedCase = false;

    try {
      // Crash recovery: if a prior worker created a case before dying and before committing
      // idempotency, resume that exact case instead of creating a duplicate!
      if (reservation.reserved && reservation.existingCaseId) {
        const existingRow = await this.loadCaseRow(companyId, reservation.existingCaseId);
        await this.assertBoundSourcesStillValid(companyId, existingRow, input.auth);
        const existingSpec = await this.loadDefinitionSpec(companyId, existingRow.definitionId);
        committedCase = true;
        return await this.commitChange(beginChange(existingRow), existingSpec, reservation, {
          orchestrate: input.autoOrchestrate !== false,
        });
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
          if (k.startsWith("__")) continue;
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
          if (k.startsWith("__")) continue;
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

      if (spec.ganglion) {
        if (!input.boardUserId) throw new Error("仅允许已验证的用户发起神经节任务。");
        const goal = input.materials?.目标?.trim();
        if (!goal || goal.length > 500 || detectSensitiveLeak(goal)) throw new Error("请填写 1 至 500 字的脱敏目标。");
        await this.ganglions.dispatch(companyId, spec, defRow.id);
        materials.__ganglionOwner = { value: input.boardUserId, origin: "user", updatedAt: nowIso };
      }
      if (this.directory) {
        if (!input.boardUserId) throw new Error("缺少组织发起人。");
        materials.__directoryRoute = { value: input.boardUserId, origin: "user", updatedAt: nowIso };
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

      const change = beginChange({
        id: caseId, companyId, definitionId: defRow.id, scene: defRow.scene,
        definitionVersion: defRow.version, name: defRow.name, state: "need", nextIndex: 0,
        materials, stepOutputs: {}, proofs: [], referenceSourceId: input.referenceSourceId ?? null,
        referenceRev, linkedIssueId, activeApprovalId: null, manualTransfer: false, delivery: null,
        message: "", rev: 1, createdAt: nowIso, updatedAt: nowIso,
      });
      change.writes.push({
        sql: `INSERT INTO ${table(this.ctx, "flow_cases")}
              (id, company_id, definition_id, scene, definition_version, name, state, next_index,
               materials, step_outputs, proofs, reference_source_id, reference_rev, linked_issue_id, manual_transfer, message, rev)
              VALUES ($1, $2, $3, $4, $5, $6, 'need', 0, $7::jsonb, '{}'::jsonb, '[]'::jsonb, $8, $9, $10, false, '', 1)`,
        params: [
          caseId, companyId, defRow.id, defRow.scene, defRow.version, defRow.name,
          JSON.stringify(materials), input.referenceSourceId ?? null, referenceRev, linkedIssueId,
        ],
      });
      const view = await this.commitChange(change, spec, reservation, {
        orchestrate: input.autoOrchestrate !== false,
      });
      committedCase = true;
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

  async readCase(companyId: string, caseId: string, caller?: FlowCallerContext) {
    const row = await this.loadCaseRow(companyId, caseId);
    const spec = await this.loadDefinitionSpec(companyId, row.definitionId);
    const steps = await this.loadSteps(companyId, caseId);
    let stripDraftMaterials = false;
    let sourceBlockedMessage: string | null = null;
    if (row.state === "draft_pending") {
      try {
        await this.assertBoundSourcesStillValid(companyId, row, caller);
      } catch {
        // Fail CLOSED: never return previously copied Feishu materials when source was revoked/expired/unauthorized.
        stripDraftMaterials = true;
        sourceBlockedMessage = "关联资料已失效、变更或无读取权限。请在资料管理中核对版本和访问权限。";
      }
    }
    const safeRow = sourceBlockedMessage ? { ...row, message: sourceBlockedMessage } : row;
    let ganglion: GanglionView | undefined;
    let revisionNote: string | undefined;
    if (spec.ganglion) {
      const members = caller
        ? await this.ganglions.dispatch(companyId, spec)
        : await this.ganglions.members(companyId, spec.ganglion);
      ganglion = { ...spec.ganglion, members };
      if (caller) {
        const member = members.find(m => m.agentId && m.agentId === caller.agentId);
        if (!member) throw new Error("仅本神经节在岗成员可读取任务。");
        if (member.roleKey !== ganglion.leadRole) {
          const lead = members.find(m => m.roleKey === spec.ganglion?.leadRole);
          await this.ganglions.assertChild(companyId, row.linkedIssueId, lead?.agentId ?? null, caller);
        } else if (caller.issueId && caller.issueId !== row.linkedIssueId) {
          throw new Error("主岗任务与神经节目标不符。");
        }
        if (member.roleKey === ganglion.leadRole && row.state === "draft_pending" && !stripDraftMaterials) {
          const note = row.proofs.filter(p => p.stepCode === "DELIVERY" && p.decision === "return").at(-1)?.proof;
          if (note && !detectSensitiveLeak(note)) revisionNote = note;
        }
      }
    }
    const view = this.caseView(safeRow, spec, steps, { stripDraftMaterials });
    // Resolve only after the current read's access checks, never in a replay snapshot.
    const step = spec.steps[row.nextIndex];
    if (
      !stripDraftMaterials && step && view.draftContext &&
      (!caller || (caller.roleKeys?.includes(step.role) &&
        (caller.issueId == null || caller.issueId === row.linkedIssueId)))
    ) {
      const selected = selectDraftSkills(row, step, view.draftContext);
      if (selected.length) view.draftContext.selectedSkills = selected;
    }
    return { ...view, ganglion, revisionNote };
  }

  private caseView(
    row: FlowCaseRecord,
    spec: FlowDefinitionSpec,
    steps: FlowStepLog[],
    opts: { stripDraftMaterials?: boolean } = {},
  ) {
    const currentStep =
      row.state === "done" || row.state === "stopped" ? null : spec.steps[row.nextIndex] ?? null;

    const draftContext: SanitizedCaseView["draftContext"] =
      currentStep && currentStep.mode === "draft"
        ? buildSanitizedDraftContext(currentStep, opts.stripDraftMaterials ? {} : row.materials, steps)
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
      return this.replayCase(companyId, reservation.replay, input.caller);
    }
    const reservedKey = reservation.reserved ? reservation.key : undefined;
    const lockTimestamp = reservation.reserved ? reservation.lockTimestamp : undefined;
    let committedMutation = false;

    try {
      const row = await this.loadCaseRow(companyId, input.caseId);
      const change = beginChange(row);
      if (row.rev !== input.expectedRev) {
        throw new Error(`Revision conflict: expected ${input.expectedRev}, current ${row.rev}`);
      }
      if (row.state === "done" || row.state === "stopped") {
        throw new Error(`Case ${row.id} is already in terminal state "${row.state}"`);
      }

      const spec = await this.loadDefinitionSpec(companyId, row.definitionId);
      const nowIso = new Date(this.now()).toISOString();

      if (spec.ganglion) {
        if (input.action === "stop") {
          if (!input.caller?.verifiedBoard || (!input.caller.isAdmin && input.caller.userId !== row.materials.__ganglionOwner?.value)) {
            throw new Error("只有发起人或管理员能停止神经节任务。");
          }
        } else {
          const members = await this.ganglions.dispatch(companyId, spec);
          const leadId = members.find(m => m.roleKey === spec.ganglion?.leadRole)?.agentId;
          if (input.action !== "draft" || !leadId || input.caller?.agentId !== leadId ||
              (input.caller.issueId && input.caller.issueId !== row.linkedIssueId) ||
              !UUID_RE.test(input.caller.runId ?? "") || input.materials || input.inputText) {
            throw new Error("只有当前主岗的有效运行才能提交神经节交付，不允许替换任务目标。");
          }
        }
      }
      if (input.action === "stop") {
        const activeStep = spec.steps[row.nextIndex];
        if (
          input.caller &&
          !input.caller.isAdmin && !spec.ganglion &&
          activeStep?.role &&
          !callerHasRole(input.caller, activeStep.role)
        ) {
          throw new Error(
            `Caller is not authorized to stop case at step ${activeStep.code} owned by role "${activeStep.role}".`,
          );
        }
        this.stageCase(change, { state: "stopped", activeApprovalId: null, message: "已停止流程派发。" });
        const view = await this.commitChange(change, spec, reservation, { advance: false });
        committedMutation = true;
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
        this.stageCase(change, { materials: nextMaterials, message: "" });
        const view = await this.commitChange(change, spec, reservation);
        committedMutation = true;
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
          if (targetIdx <= row.nextIndex) {
            returnedForRework = true;
          }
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

        const approvalId = await this.confirmLinkedCard(
          companyId, row, currentStep, decision, proof, input.caller, input.approvalId,
        );
        const proofRecord: StepProof = {
          stepCode: currentStep.code,
          decision,
          proof,
          ...(approvalId ? { approvalId } : {}),
          at: nowIso,
        };

        this.stageCase(change, {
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
        this.stageStep(change, {
          stepIndex: row.nextIndex,
          stepCode: currentStep.code,
          roleKey: currentStep.role,
          kind: returnedForRework ? "review" : "confirmed",
          summary,
          structuredOutput: { decision, manualTransfer, returnedForRework, hasProof: true, handoff },
          approvalId,
          runId: null,
        });

        // When rewinding onto a compute step, stay in `need` so operator/agent supplies corrected materials
        // rather than immediately re-evaluating stale materials back into the rejected gate.
        const rewindStep = returnedForRework ? spec.steps[nextIndex] : null;
        const view = await this.commitChange(change, spec, reservation, {
          advance: nextIndex < spec.steps.length && rewindStep?.mode !== "compute",
        });
        committedMutation = true;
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

        const validRunId =
          input.caller?.runId && UUID_RE.test(input.caller.runId.trim())
            ? input.caller.runId.trim()
            : null;
        this.stageCase(change, {
          nextIndex,
          materials: nextMaterials,
          state: nextIndex >= spec.steps.length ? "done" : "need",
          message: "",
        });
        this.stageStep(change, {
          stepIndex: row.nextIndex,
          stepCode: currentStep.code,
          roleKey: currentStep.role,
          kind: "draft",
          summary: draftText,
          structuredOutput: {
            draftSummary: draftText.slice(0, 600),
            handoff,
            executionProof: {
              agentId: input.caller?.agentId ?? null,
              runId: validRunId,
              skill: currentStep.skill ?? null,
            },
          },
          approvalId: null,
          runId: validRunId,
        });

        const view = await this.commitChange(change, spec, reservation, { advance: nextIndex < spec.steps.length });
        committedMutation = true;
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
      return this.replayCase(companyId, reservation.replay, input.caller);
    }
    const reservedKey = reservation.reserved ? reservation.key : undefined;
    const lockTimestamp = reservation.reserved ? reservation.lockTimestamp : undefined;
    let committedMutation = false;

    try {
      const row = await this.loadCaseRow(companyId, input.caseId);
      const change = beginChange(row);
      if (row.rev !== input.expectedRev) {
        throw new Error(`Revision conflict: expected ${input.expectedRev}, current ${row.rev}`);
      }
      if (row.state !== "done") {
        throw new Error(`Only completed cases can be delivered (current state: ${row.state})`);
      }
      if (row.delivery) throw new Error("Delivery decision already recorded for this case.");

      const steps = await this.loadSteps(companyId, row.id);
      const lastStep = steps.at(-1);
      const owner = row.materials.__ganglionOwner?.value;
      const isGroup = isGanglion(row.scene);
      const managed = !!row.materials.__directoryRoute;
      if (managed) {
        if (!input.caller?.verifiedBoard || input.caller.agentId || !input.caller.userId ||
            !this.directory?.mayDeliver(row, input.caller.userId, input.decision)) {
          throw new Error("请由当前任务指定的复核人或决策人在智脉工作台处理。");
        }
      } else if (isGroup && (!owner || !input.caller?.verifiedBoard || input.caller.agentId || input.caller.userId !== owner)) {
        throw new Error("仅已验证的任务发起人可验收或退回神经节成果。");
      }
      if (
        !managed && !isGroup && input.caller &&
        !input.caller.isAdmin &&
        lastStep?.roleKey &&
        !callerHasRole(input.caller, lastStep.roleKey)
      ) {
        throw new Error(
          `Caller is not authorized to decide delivery owned by role "${lastStep.roleKey}".`,
        );
      }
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

      const spec = await this.loadDefinitionSpec(companyId, row.definitionId);
      if (input.decision === "return") {
        if (spec.ganglion) {
          await this.ganglions.dispatch(companyId, spec);
          if (/(?:https?:|@|sk-|Bearer |api[_-]?key|密码|密钥|\d+\s*(?:元|万元))/i.test(proof.normalize("NFKC"))) {
            throw new Error("请在修改意见中移除链接、金额、账号和密钥。");
          }
        }
        const rewindIndex = findRewindIndex(spec, spec.steps.length);
        const returnProof: StepProof = {
          stepCode: "DELIVERY",
          decision: "return",
          proof,
          at: nowIso,
        };
        this.stageCase(change, {
          nextIndex: rewindIndex,
          state: "need",
          delivery: null,
          proofs: [...row.proofs, returnProof],
          message: `交付验收已退回至 ${spec.steps[rewindIndex]!.code} 修改。`,
        });
        this.stageStep(change, {
          stepIndex: rewindIndex,
          stepCode: "DELIVERY",
          roleKey: "org",
          kind: "review",
          summary: `交付验收退回至 ${spec.steps[rewindIndex]!.code} 修改`,
          structuredOutput: { decision: "return", rewindTo: spec.steps[rewindIndex]!.code },
          approvalId: null,
          runId: null,
        });

        const view = await this.commitChange(change, spec, reservation, {
          advance: spec.steps[rewindIndex]!.mode !== "compute",
        });
        committedMutation = true;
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

        return view;
      }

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
      this.stageCase(change, {
        delivery,
        activeApprovalId: null,
        message: "已确认验收交付并沉淀决策记忆。",
      });
      if (this.memories && memoryId) {
        // A managed single draft replaces the returned version; earlier drafts stay in the case history.
        const singleDelivery = isGroup || (managed && spec.steps.length === 1 && spec.steps[0]?.mode === "draft");
        const stepHighlights = steps
          .filter((s) => s.kind === "checked" || s.kind === "confirmed" || s.kind === "draft")
          .slice(singleDelivery ? -1 : -6)
          .map((s) => {
            const handoff = s.structuredOutput.handoff as HandoffEnvelope | undefined;
            const rawSummary = handoff?.sanitizedSummary ?? s.summary.slice(0, 120);
            const safeSummary = detectSensitiveLeak(rawSummary)
              ? `${s.stepCode} 已核验（敏感数值保留于本地账本）`
              : rawSummary;
            return `${s.stepCode}: ${safeSummary}`;
          })
          .join(" | ");
        const sourceRevs: Record<string, number> = {};
        if (row.referenceSourceId && row.referenceRev != null) {
          sourceRevs[row.referenceSourceId] = row.referenceRev;
        }
        const rawBound = row.materials.__bound_sources?.value;
        if (rawBound) {
          try {
            const parsed = JSON.parse(rawBound) as Record<string, unknown>;
            for (const [srcId, rev] of Object.entries(parsed)) {
              if (typeof srcId === "string" && srcId.trim() && typeof rev === "number") {
                sourceRevs[srcId] = rev;
              }
            }
          } catch {
            // Ignore malformed metadata
          }
        }
        const memory = this.memories.prepareRecord(companyId, {
          id: memoryId,
          scene: row.scene,
          caseId: row.id,
          roleKey: lastStep?.roleKey ?? "org",
          entityRefs: input.entityRefs ?? {},
          summary: `[${row.name}] 正式交付已验收：${proof}`,
          rationale: stepHighlights,
          sourceRevs,
        });
        change.writes.push(memory.write);
      }

      const view = await this.commitChange(change, spec, reservation, { advance: false });
      committedMutation = true;
      if (row.linkedIssueId && typeof this.ctx.issues?.update === "function") {
        try {
          await this.ctx.issues.update(row.linkedIssueId, { status: "done" }, companyId);
        } catch {
          // Best-effort tracking issue closure.
        }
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

      return view;
    } catch (err) {
      if (!committedMutation) {
        await this.releaseIdempotency(companyId, reservedKey, lockTimestamp);
      }
      throw err;
    }
  }

  private advanceDeterministic(change: CaseChange, spec: FlowDefinitionSpec): void {
    while (change.row.nextIndex < spec.steps.length) {
      const { row } = change;
      const step = spec.steps[row.nextIndex]!;
      const flatMaterials = Object.fromEntries(
        Object.entries(row.materials).map(([k, v]) => [k, v.value]),
      );

      if (step.requiredFields && step.requiredFields.length > 0) {
        const missing = step.requiredFields.filter((k) => !flatMaterials[k]?.trim());
        if (missing.length > 0) {
          this.stageCase(change, {
            state: "need",
            message: `${step.code} 需要补充 ${missing.join("、")}（每行填写 字段=值）。`,
          });
          return;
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
          this.stageCase(change, {
            state: "need",
            message: `${step.code} ${outcome.text}`,
          });
          return;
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
        this.stageCase(change, {
          nextIndex,
          stepOutputs: nextOutputs,
          state: nextIndex >= spec.steps.length ? "done" : "need",
          message: "",
        });
        this.stageStep(change, {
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
        continue;
      }

      if (step.mode === "gate") {
        const gatePrompt = [step.output, step.check].filter(Boolean).join(" · ") || step.name;
        this.stageCase(change, {
          state: "review",
          message: `${step.code} 待人工核验：${gatePrompt}`,
        });
        return;
      }

      if (step.mode === "draft") {
        this.stageCase(change, {
          state: "draft_pending",
          message: `${step.code} 待起草（请调用 zhimai_flow_read 获取脱敏上下文，生成草稿后调用 zhimai_flow_submit action=draft）。`,
        });
        return;
      }
    }

    if (change.row.state !== "done") {
      this.stageCase(change, { state: "done", message: "流程步骤已全部完成，待验收。" });
    }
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

  // A host confirmation is a decision on a specific case revision. Do not trust an
  // interaction ID supplied by a tool caller or treat an expired card as acceptance.
  private async confirmLinkedCard(
    companyId: string,
    row: FlowCaseRecord,
    step: FlowStepSpec,
    decision: string,
    proof: string,
    caller: FlowCallerContext | undefined,
    suppliedCardId: string | undefined,
  ): Promise<string | null> {
    const issueId = row.linkedIssueId;
    if (!issueId) {
      if (row.activeApprovalId || suppliedCardId !== undefined) {
        throw new Error("Missing linked issue for this confirmation.");
      }
      return null;
    }
    // Recover a lost binding only by the key the host received for this exact
    // revision. Never select the latest card or trust an ID from the caller.
    const key = `gate:${row.id}:${step.code}:${row.rev}`;
    const cards = await this.ctx.issues.listInteractions(issueId, companyId);
    const matches = cards.filter((card) => card.companyId === companyId && card.issueId === issueId &&
      card.kind === "request_confirmation" && card.idempotencyKey === key);
    const card = matches[0];
    if (!card || matches.length !== 1 || (row.activeApprovalId && card.id !== row.activeApprovalId)) {
      throw new Error("Confirmation does not match this company, issue, step and revision.");
    }
    const cardId = card.id;
    if (suppliedCardId !== undefined && suppliedCardId !== cardId) {
      throw new Error("Approval ID does not match this gate.");
    }

    // Map native 2-button confirmation card cleanly across BOTH standard ("通过"/"退回"/"转人工")
    // and custom multi-option gates (e.g. O02 "仅退款"/"退货退款"/"转人工", Q09 "涉及投放"/"不涉及投放"/"转人工"):
    // - Primary approval option (`choices[0]`, unless it is "退回" or "转人工") -> `accept`.
    // - Any alternative/rejection/manual-handoff option -> `reject` (with explicit `[decision]` reason),
    //   preventing orphan pending cards AND preventing permanent deadlock when rejected in Paperclip Web UI!
    const choices = step.options ?? ["通过", "退回", "转人工"];
    const acceptChoice =
      choices[0] && choices[0] !== "退回" && choices[0] !== "转人工" ? choices[0] : null;
    const action: "accept" | "reject" = decision === acceptChoice ? "accept" : "reject";
    const expected = action === "accept" ? "accepted" : "rejected";
    if (card.status === expected) return cardId;
    if (card.status !== "pending") throw new Error("Decision conflicts with the native confirmation.");
    const actorUserId = caller?.userId?.trim();
    if (!actorUserId || caller?.agentId) {
      throw new Error("A pending human confirmation requires a verified board user.");
    }
    const rejectReason = decision === "退回" ? proof : `[${decision}] ${proof}`;
    // The host rechecks active membership and serializes conflicting decisions.
    // On retry after a lost reply the matching final state above is sufficient.
    const { interaction } = await this.ctx.issues.respondInteraction(
      issueId,
      cardId,
      { action, actorUserId, ...(action === "reject" ? { reason: rejectReason } : {}) },
      companyId,
    );
    if (interaction.id !== cardId || interaction.companyId !== companyId ||
        interaction.issueId !== issueId || interaction.kind !== "request_confirmation" ||
        interaction.status !== expected) {
      throw new Error("Decision conflicts with the native confirmation.");
    }
    return cardId;
  }

  /**
   * Bidirectional approval reconciliation: invoked when a board user resolves a native
   * Paperclip confirmation card directly in Paperclip Web UI (`approval.decided` event).
   * Advances unambiguous gates atomically using deterministic idempotency key `native-card:<id>`.
   */
  async reconcileNativeConfirmation(
    companyId: string,
    input: {
      issueId: string;
      interactionId: string;
      status: "accepted" | "rejected";
      actorUserId: string;
      reason?: string | null;
      caller?: FlowCallerContext;
    },
  ): Promise<{ reconciled: boolean; reason?: string; caseId?: string }> {
    const cleanIssue = input.issueId.trim();
    const cleanCard = input.interactionId.trim();
    const cleanActor = input.actorUserId.trim();
    if (!cleanIssue || !cleanCard || !cleanActor) {
      return { reconciled: false, reason: "invalid_event_fields" };
    }
    const candidates = await this.ctx.db.query<Record<string, unknown>>(
      `SELECT * FROM ${table(this.ctx, "flow_cases")}
       WHERE company_id = $1 AND linked_issue_id = $2 AND state = 'review'`,
      [companyId, cleanIssue],
    );
    const matching = candidates.map(mapCaseRow).find(
      (c) => !c.activeApprovalId || c.activeApprovalId === cleanCard,
    );
    if (!matching) {
      return { reconciled: false, reason: "no_pending_review_case" };
    }
    const spec = await this.loadDefinitionSpec(companyId, matching.definitionId);
    const step = spec.steps[matching.nextIndex];
    if (!step || step.mode !== "gate") {
      return { reconciled: false, reason: "not_on_gate_step" };
    }

    const choices = step.options ?? ["通过", "退回", "转人工"];
    const acceptChoice =
      choices[0] && choices[0] !== "退回" && choices[0] !== "转人工" ? choices[0] : null;
    let resolvedDecision: string | null = null;
    if (input.status === "accepted") {
      resolvedDecision = acceptChoice;
    } else if (choices.includes("退回")) {
      resolvedDecision = "退回";
    } else if (choices.length === 2) {
      resolvedDecision = choices[1]!;
    } else {
      // Custom 3+ option gate without "退回" (e.g., O02): native Reject is ambiguous across non-first options.
      await this.events?.emit(companyId, "flow.confirmation_needs_disambiguation", "flow_case", matching.id, {
        stepCode: step.code,
        interactionId: cleanCard,
        options: choices.filter((c) => c !== acceptChoice),
      });
      return { reconciled: false, reason: "ambiguous_custom_rejection", caseId: matching.id };
    }
    if (!resolvedDecision) {
      return { reconciled: false, reason: "no_mappable_decision", caseId: matching.id };
    }

    const rawReason = (input.reason ?? "").trim();
    const fallbackProof =
      input.status === "accepted"
        ? `Paperclip 原生确认卡已通过（${step.code}）`
        : `Paperclip 原生确认卡已退回（${step.code}）`;
    const safeProof =
      rawReason.length >= 5 && rawReason.length <= 1800 && !detectSensitiveLeak(rawReason)
        ? rawReason
        : fallbackProof;

    await this.submitStep(companyId, {
      caseId: matching.id,
      expectedRev: matching.rev,
      action: "confirm",
      decision: resolvedDecision,
      proof: safeProof,
      approvalId: cleanCard,
      idempotencyKey: `native-card:${cleanCard}`,
      caller: input.caller ?? { userId: cleanActor, isAdmin: false },
    });
    return { reconciled: true, caseId: matching.id };
  }

  private async recordOutbox(
    companyId: string,
    caseId: string,
    caseRev: number,
    stepCode: string,
    kind: "wakeup" | "confirmation",
    status: "completed" | "failed",
    lastError: string | null = null,
  ): Promise<void> {
    try {
      await this.ctx.db.execute(
        `INSERT INTO ${table(this.ctx, "flow_orchestration_outbox")}
         (id, company_id, case_id, case_rev, step_code, kind, status, attempts, last_error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8)
         ON CONFLICT (company_id, case_id, case_rev, step_code, kind) DO UPDATE SET
           status = EXCLUDED.status,
           attempts = ${table(this.ctx, "flow_orchestration_outbox")}.attempts + 1,
           last_error = EXCLUDED.last_error,
           updated_at = now()`,
        [randomUUID(), companyId, caseId, caseRev, stepCode, kind, status, lastError?.slice(0, 240) ?? null],
      );
    } catch {
      // Non-fatal in minimal test stubs without outbox table.
    }
  }

  async reorchestrateCase(
    companyId: string,
    caseId: string,
    actor?: { userId: string; isAdmin: boolean },
  ): Promise<{ orchestrated: boolean; state: FlowCaseState; stepCode: string | null }> {
    const row = await this.loadCaseRow(companyId, caseId);
    const spec = await this.loadDefinitionSpec(companyId, row.definitionId);
    if (spec.ganglion && (!actor || (!actor.isAdmin && actor.userId !== row.materials.__ganglionOwner?.value))) {
      throw new Error("只有发起人或管理员可重新派发神经节任务。");
    }
    const step = spec.steps[row.nextIndex];
    if (!step) return { orchestrated: false, state: row.state, stepCode: null };
    if (row.state === "draft_pending" && step.mode === "draft") {
      await this.orchestrateDraftWakeup(companyId, row.id, step);
      return { orchestrated: true, state: row.state, stepCode: step.code };
    }
    if (row.state === "review" && step.mode === "gate") {
      const prompt = [step.output, step.check].filter(Boolean).join(" · ") || step.name;
      await this.orchestrateGateConfirmation(companyId, row.id, step, prompt);
      return { orchestrated: true, state: row.state, stepCode: step.code };
    }
    return { orchestrated: false, state: row.state, stepCode: step.code };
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
    const row = await this.loadCaseRow(companyId, caseId);
    const agentId = isGanglion(row.scene)
      ? (await this.ganglions.dispatch(companyId, await this.loadDefinitionSpec(companyId, row.definitionId)))
          .find(member => member.roleKey === step.role)?.agentId
      : await this.resolveRoleAgentId(companyId, step.role);
    if (isGanglion(row.scene) && !agentId) throw new Error("神经节主岗不可用。");
    if (!agentId && !row.linkedIssueId) {
      await this.recordOutbox(companyId, row.id, row.rev, step.code, "wakeup", "failed", "vacant_role");
      await this.events?.emit(companyId, "flow.orchestration_failed", "flow_case", row.id, {
        stepCode: step.code,
        roleKey: step.role,
        kind: "wakeup",
        reason: "vacant_role",
      });
      return;
    }
    const issueId = await this.ensureTrackingIssue(companyId, row, agentId ?? null);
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
          ...(step.skill ? [`指定技能：\`${step.skill}\``] : []),
          ...(selectDraftSkills(row, step, safeCtx).length
            ? ["仅按本轮 `zhimai_flow_read` 返回的 `draftContext.selectedSkills` 使用辅助方法，不沿用历史选择。"]
            : []),
          ...(step.output ? [`预期交付物：${step.output.slice(0, 240)}`] : []),
          ...(step.check ? [`验收标准：${step.check.slice(0, 240)}`] : []),
          ...(step.fail ? [`失败/退回条件：${step.fail.slice(0, 240)}`] : []),
          `可用脱敏字段：${safeKeys.length > 0 ? safeKeys.join("、") : "（见 zhimai_flow_read）"}`,
          `请先调用 \`zhimai_flow_read(caseId="${row.id}")\` 获取脱敏上下文，完成后调用 \`zhimai_flow_submit(caseId="${row.id}", expectedRev=${row.rev}, action="draft", draftText="...")\`。`,
        ].join("\n");
        await this.ctx.issues.createComment(issueId, comment, companyId);
      }
      if (agentId && typeof this.ctx.issues?.requestWakeup === "function") {
        await this.ctx.issues.requestWakeup(issueId, companyId, {
          reason: "flow_draft_pending",
          contextSource: this.ctx.manifest.id,
          idempotencyKey: `wake:${row.id}:${step.code}:${row.rev}`,
        });
        await this.recordOutbox(companyId, row.id, row.rev, step.code, "wakeup", "completed", null);
        await this.events?.emit(companyId, "flow.agent_woken", "flow_case", row.id, {
          stepCode: step.code,
          roleKey: step.role,
          agentId,
          issueId,
          ...(step.skill ? { skill: step.skill } : {}),
        });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.name || "wakeup_error" : "wakeup_error";
      await this.recordOutbox(companyId, row.id, row.rev, step.code, "wakeup", "failed", reason);
      await this.events?.emit(companyId, "flow.orchestration_failed", "flow_case", row.id, {
        stepCode: step.code,
        roleKey: step.role,
        kind: "wakeup",
        reason,
      });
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
            await this.recordOutbox(companyId, row.id, row.rev, step.code, "confirmation", "completed", null);
            await this.events?.emit(companyId, "flow.confirmation_requested", "flow_case", row.id, {
              stepCode: step.code,
              issueId,
              confirmationId: card.id,
            });
          }
        }
      }
    } catch (err) {
      const reason = err instanceof Error ? err.name || "confirmation_error" : "confirmation_error";
      await this.recordOutbox(companyId, row.id, row.rev, step.code, "confirmation", "failed", reason);
      await this.events?.emit(companyId, "flow.orchestration_failed", "flow_case", row.id, {
        stepCode: step.code,
        roleKey: step.role,
        kind: "confirmation",
        reason,
      });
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
          `Reference source ${sourceId} changed mid-flight (case bound to rev ${expectedRev}, live rev ${src.rev}); refresh case materials before advancing.`,
        );
      }
      const srcGrants = asRecord<string[]>(src.grants, []);
      if (caller && !callerMatchesGrants(caller, srcGrants)) {
        throw new Error(
          `Caller is no longer authorized for restricted source ${sourceId} bound to this case.`,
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

  private stageStep(change: CaseChange, entry: Omit<FlowStepLog, "id" | "createdAt">) {
    const id = randomUUID();
    change.addedSteps.push({ ...entry, id, createdAt: new Date(this.now()).toISOString() });
    change.writes.push({
      sql: `INSERT INTO ${table(this.ctx, "flow_steps")}
            (id, company_id, case_id, step_index, step_code, role_key, kind, summary, structured_output, approval_id, run_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
      params: [
        id, change.row.companyId, change.row.id, entry.stepIndex, entry.stepCode, entry.roleKey,
        entry.kind, entry.summary, JSON.stringify(entry.structuredOutput), entry.approvalId, entry.runId,
      ],
    });
  }

  private stageCase(
    change: CaseChange,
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
  ): void {
    const current = change.row;
    const next = { ...current, ...patch, rev: current.rev + 1, updatedAt: new Date(this.now()).toISOString() };
    change.writes.push({
      sql: `UPDATE ${table(this.ctx, "flow_cases")}
            SET state = $1, next_index = $2, materials = $3::jsonb, step_outputs = $4::jsonb,
                proofs = $5::jsonb, active_approval_id = $6, manual_transfer = $7, delivery = $8::jsonb,
                message = $9, rev = rev + 1, updated_at = now()
            WHERE company_id = $10 AND id = $11 AND rev = $12`,
      params: [
        next.state, next.nextIndex, JSON.stringify(next.materials), JSON.stringify(next.stepOutputs),
        JSON.stringify(next.proofs), next.activeApprovalId, next.manualTransfer,
        next.delivery ? JSON.stringify(next.delivery) : null, next.message,
        current.companyId, current.id, current.rev,
      ],
    });
    change.row = next;
  }
}
