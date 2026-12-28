import { ApiError, api } from "../api/client";

export const ZHIMAI_PLUGIN_ORG_ID = "zhimai.plugin-org";

export function makeIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `web-${prefix}-${rand}`;
}

export interface PluginGanglion {
  mission: string;
  leadRole: string;
  memberRoles: string[];
  sop: string;
}

export interface PluginFlowDefinition {
  hasCollaboration?: boolean;
  id: string;
  scene: string;
  version: string;
  name: string;
  detail: string;
  enabled: boolean;
  requireSource: boolean;
  rev: number;
  stepCount: number;
  updatedAt: string;
  ganglion?: PluginGanglion;
}

export type GanglionDefinition = PluginFlowDefinition & { ganglion: PluginGanglion };

export function savePluginGanglion(
  companyId: string,
  params: PluginGanglion & { name: string } & (
    { scene: string; expectedRev: number } | { scene?: never; expectedRev?: never }
  ),
) {
  return callPluginAction<GanglionDefinition>(companyId, "ganglion-save", { ...params });
}

export interface PluginFlowDelivery {
  decision: "accept" | "return";
  actor: string;
  at: string;
  rev: number;
  memoryId?: string;
}

export type CollaborationPhase = "queued" | "review" | "decision" | "closed" | "accepted";

export interface PluginFlowCase {
  collaborationPhase?: CollaborationPhase;
  id: string;
  companyId: string;
  definitionId: string;
  scene: string;
  definitionVersion: string;
  name: string;
  state: "need" | "review" | "draft_pending" | "done" | "stopped" | string;
  nextIndex: number;
  materialKeys: string[];
  completedOutputSteps?: string[];
  proofCount: number;
  referenceSourceId?: string | null;
  referenceRev?: number | null;
  linkedIssueId: string | null;
  activeApprovalId: string | null;
  manualTransfer: boolean;
  delivery: PluginFlowDelivery | null;
  message: string;
  rev: number;
  createdAt: string;
  updatedAt: string;
}

export interface PluginFlowsData {
  definitions: PluginFlowDefinition[];
  cases: PluginFlowCase[];
}

export interface PluginFlowStepSpec {
  index: number;
  code: string;
  name: string;
  mode: "gate" | "compute" | "draft";
  role: string;
  roleName: string;
  requiredFields: string[];
  options: string[];
  output: string;
  check: string;
}

export interface PluginFlowHandoff {
  fromStep: string;
  toStep: string | null;
  roleKey: string;
  kind: "checked" | "confirmed" | "draft";
  deliverableHash: string;
  sanitizedSummary: string;
  verifiedAt: string;
}

export interface PluginFlowStepLog {
  stepIndex: number;
  stepCode: string;
  roleKey: string;
  kind: "checked" | "confirmed" | "draft" | "need" | "review";
  sanitizedSummary: string;
  handoffHash: string | null;
  createdAt: string;
}

export interface PluginFlowDetail {
  case: PluginFlowCase;
  ganglion?: PluginGanglion & { members: Pick<PluginOrgIdentity, "roleKey" | "displayName" | "agentId" | "status">[] };
  currentStep: PluginFlowStepSpec | null;
  latestHandoff: PluginFlowHandoff | null;
  steps: PluginFlowStepLog[];
  idempotentReplay?: boolean;
}

export interface PluginOrgAdmin {
  userId: string;
  role: string;
  status: string;
  handedOverTo: string | null;
}

export interface PluginOrgIdentity {
  id: string;
  companyId?: string;
  roleKey: string;
  displayName: string;
  agentId: string | null;
  status: "active" | "paused" | string;
  ownedByCompany?: boolean;
}

export interface PluginOrgMemberRole {
  companyId?: string;
  userId: string;
  roleKey: string;
  status: "active" | "revoked" | string;
  grantedBy: string;
  updatedAt: string;
}

export interface PluginFeishuSourceMeta {
  id: string;
  sourceKey: string;
  sourceType: string;
  title: string;
  rev: number;
  leaseUntilMs: number;
  lastVerifiedMs?: number;
  lastError?: string | null;
  reviewRequired: boolean;
  syncToWiki: boolean;
  grants: string[];
}

export interface PluginOrgGovernance {
  admins: PluginOrgAdmin[];
  identities: PluginOrgIdentity[];
  memberRoles: PluginOrgMemberRole[];
  feishuSources: PluginFeishuSourceMeta[];
  feishuSourcesFailed?: boolean;
}

export interface PluginOrgMemory {
  id: string;
  companyId?: string;
  scene: string;
  caseId: string | null;
  roleKey: string;
  summary: string;
  rationale: string;
  status: string;
  createdAt: string;
}

export function isPluginOrgUnavailable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 404 || error.status === 501) return true;
  if (error.status === 502 && error.body && typeof error.body === "object") {
    const code = (error.body as { code?: unknown }).code;
    if (code === "WORKER_UNAVAILABLE") return true;
  }
  return false;
}

export function formatPluginOrgError(error: unknown, fallback = "操作未完成，请刷新后重试。"): string {
  if (error instanceof ApiError) {
    const body = error.body && typeof error.body === "object"
      ? (error.body as { message?: unknown; error?: unknown })
      : null;
    const raw = typeof body?.message === "string"
      ? body.message
      : typeof body?.error === "string"
        ? body.error
        : error.message;
    if (/failed query|\bselect .+ from |\binsert into |\bupdate .+ set /i.test(raw)) {
      return "暂时无法访问数据，请稍后重试。";
    }
    if (/not an active administrator/i.test(raw)) {
      return "当前账号不是公司有效管理员，也尚未获得对应神经元的任职。";
    }
    if (/requires an authorized referenceSourceId/i.test(raw)) {
      return "未匹配到有效资料。请选择可用的资料，或核对客户、订单、商品和直播场次。";
    }
    if (/changed mid-flight/i.test(raw)) {
      return "流程引用的资料版本已变更。请核对新版内容后重新发起，原流程不会自动切换版本。";
    }
    if (/not authorized to read restricted source/i.test(raw)) {
      return "当前岗位无权查看这份资料，请刷新后重新选择。";
    }
    if (/not authorized to use restricted reference source/i.test(raw)) {
      return "当前岗位无权引用这份资料，请刷新后重新选择。";
    }
    if (/not authorized to/i.test(raw)) {
      return "当前节点归属其他神经元，你的账号暂无审批或操作权限。";
    }
    if (/Revision conflict|Concurrent update/i.test(raw)) {
      return "流程版本刚刚已有更新，请刷新后再操作。";
    }
    if (/sensitive data guard/i.test(raw)) {
      return "提交内容包含敏感金额、账号或密钥信息，请改为脱敏结论后重试。";
    }
    if (/revoked or expired|lease|acknowledge review/i.test(raw)) {
      return "关联飞书资料已过期、变更或撤权，请先重新同步飞书资料。";
    }
    if (raw.trim()) return raw.trim().slice(0, 220);
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim().slice(0, 220);
  }
  return fallback;
}

async function callPluginData<T>(
  companyId: string,
  key: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const envelope = await api.post<{ data: T }>(
    `/plugins/${ZHIMAI_PLUGIN_ORG_ID}/data/${key}`,
    { companyId, params },
  );
  return envelope.data;
}

async function callPluginAction<T>(
  companyId: string,
  key: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const envelope = await api.post<{ data: T }>(
    `/plugins/${ZHIMAI_PLUGIN_ORG_ID}/actions/${key}`,
    { companyId, params },
  );
  return envelope.data;
}

export async function fetchPluginFlows(
  companyId: string,
  filter: { scene?: string; state?: string; limit?: number } = {},
) {
  const flows = await callPluginData<PluginFlowsData>(companyId, "flows", filter);
  if (import.meta.env.MODE !== "organization") return flows;
  const ids = flows.cases.map(row => row.id).join(",");
  const { scenes, phases } = await api.get<{ scenes: string[]; phases: Record<string, CollaborationPhase> }>(
    `/companies/${companyId}/collaboration/flows?ids=${encodeURIComponent(ids)}`,
  );
  return {
    definitions: flows.definitions.map(def => ({...def, hasCollaboration:scenes.includes(def.scene)})),
    cases: flows.cases.map(row => ({...row, collaborationPhase:phases[row.id]})),
  };
}

export function fetchPluginFlowDetail(companyId: string, caseId: string) {
  return callPluginData<PluginFlowDetail>(companyId, "flow-detail", { caseId });
}

export function fetchPluginGovernance(companyId: string) {
  return callPluginData<PluginOrgGovernance>(companyId, "governance", {});
}

export function fetchPluginMemories(
  companyId: string,
  filter: { scene?: string; query?: string; roleKey?: string; limit?: number } = {},
) {
  return callPluginData<PluginOrgMemory[]>(companyId, "memories", filter);
}

export function togglePluginFlow(
  companyId: string,
  params: { definitionId: string; enabled?: boolean; requireSource?: boolean },
) {
  return callPluginAction<{ id: string; enabled: boolean; requireSource: boolean; rev: number }>(
    companyId,
    "flow-toggle",
    params,
  );
}

export function startPluginFlow(
  companyId: string,
  params: {
    scene: string;
    version?: string;
    referenceSourceId?: string;
    entityRefs?: { customer?: string; order?: string; product?: string; session?: string };
    materials?: Record<string, string>;
    inputText?: string;
    idempotencyKey: string;
  },
) {
  return callPluginAction<PluginFlowDetail>(companyId, "flow-start", params);
}

export function supplyPluginFlow(
  companyId: string,
  params: {
    caseId: string;
    expectedRev: number;
    materials?: Record<string, string>;
    inputText?: string;
    idempotencyKey: string;
  },
) {
  return callPluginAction<PluginFlowDetail>(companyId, "flow-supply", params);
}

export function confirmPluginFlow(
  companyId: string,
  params: {
    caseId: string;
    expectedRev: number;
    decision: string;
    proof: string;
    idempotencyKey: string;
  },
) {
  return callPluginAction<PluginFlowDetail>(companyId, "flow-confirm", params);
}

export function deliverPluginFlow(
  companyId: string,
  params: {
    caseId: string;
    expectedRev: number;
    decision: "accept" | "return";
    proof: string;
    idempotencyKey: string;
  },
) {
  return callPluginAction<PluginFlowDetail>(companyId, "flow-deliver", params);
}

export function draftPluginFlow(
  companyId: string,
  params: {
    caseId: string;
    expectedRev: number;
    draftText: string;
    idempotencyKey: string;
  },
) {
  return callPluginAction<PluginFlowDetail>(companyId, "flow-draft", params);
}

export function stopPluginFlow(
  companyId: string,
  params: {
    caseId: string;
    expectedRev: number;
    idempotencyKey: string;
  },
) {
  return callPluginAction<PluginFlowDetail>(companyId, "flow-stop", params);
}

export function reorchestratePluginFlow(companyId: string, caseId: string) {
  return callPluginAction<{ orchestrated: boolean; state: string; stepCode: string | null }>(
    companyId,
    "flow-reorchestrate",
    { caseId },
  );
}

export function setPluginMemberRole(
  companyId: string,
  params: { userId: string; roleKey: string; action: "grant" | "revoke" },
) {
  return callPluginAction<unknown>(companyId, "member-role-set", params);
}

export function managePluginIdentity(
  companyId: string,
  params: { roleKey: string; action: "pause" | "resume" | "unbind" | "handover"; toAgentId?: string },
) {
  return callPluginAction<unknown>(companyId, "identity-manage", params);
}

export type PluginSourceDocument = Pick<PluginFeishuSourceMeta,
  "id" | "sourceKey" | "sourceType" | "title" | "rev" | "grants" | "syncToWiki" | "leaseUntilMs"
> & { body: string; contentHash: string };

export function readPluginSource(companyId: string, sourceId: string) {
  return callPluginAction<PluginSourceDocument>(companyId, "source-read", { sourceId });
}

export function savePluginSource(companyId: string, params: {
  title: string; body: string; grants: string[];
} & ({ sourceId: string; expectedRev: number } | { sourceId?: never; expectedRev?: never })) {
  return callPluginAction<PluginSourceDocument>(companyId, "source-save", params);
}

export function syncPluginFeishuDue(companyId: string) {
  return callPluginAction<{ syncedCount: number }>(companyId, "feishu-sync-due", {});
}

export interface FeishuLocation {
  sourceType: "docx" | "wiki" | "bitable" | "minutes";
  region: "cn" | "intl";
  token: string;
  tableId?: string;
  viewId?: string;
  recordId?: string;
}

export function connectPluginFeishu(
  companyId: string,
  params: FeishuLocation & { sourceKey: string; grants: string[] },
) {
  return callPluginAction<{
    sourceId: string;
    status: "synced" | "review_required" | "revoked" | "config_error" | "grace_preserved" | "lease_expired" | "conflict";
  }>(companyId, "feishu-connect", { ...params, syncToWiki: false });
}
