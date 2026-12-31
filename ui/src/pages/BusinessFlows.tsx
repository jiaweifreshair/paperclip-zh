import { uiText, currentLanguage } from "@/i18n/workbench";
import { CompanyAssignments } from "../features/collaboration/CompanyAssignments";
import { managed, ManagedCollaboration, rehearsalBoard } from "../features/collaboration/ManagedBoard";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowRight, BookOpen, Calculator, CheckCircle2, ChevronDown, CircleCheck,
  FilePenLine, FileText, FolderOpen, GitPullRequest, Link2, Loader2, Pause, Play, Plus,
  RefreshCw, RotateCcw, Search, ShieldCheck, Sparkles, StopCircle, UsersRound, Workflow,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { ApiError, api } from "../api/client";
import { useAccountSessionQuery } from "../api/companies-query";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { Button } from "../components/ui/button";
import { Textarea } from "../components/ui/textarea";
import { FlowSourceManager } from "./FlowSourceManager";
import { NativeSelect } from "../components/ui/select";
import { unavailableSource, visibleFlowSources } from "../lib/zhimai-flow-sources";
import { GanglionManager } from "./GanglionManager";
import { ProcedureActivity } from "../components/ZhimaiCrewBoard";
import { AgentAvatar } from "../components/AgentAvatar";
import { hasZhimaiPortrait, ZhimaiPortrait } from "../components/ZhimaiPortrait";
import { ZhimaiColleague, ZhimaiGanglion } from "../components/icons/zhimai-colleague";
import civilization from "../components/zhimai-crew/civilization.svg?no-inline";
import team from "../components/zhimai-crew/team.svg?no-inline";
import { useCopyAction } from "../lib/use-copy-action";
import type { BusinessPlan as Plan, Registry } from "../lib/zhimai-work";
import {
  confirmPluginFlow,
  deliverPluginFlow,
  draftPluginFlow,
  fetchPluginFlowDetail,
  fetchPluginFlows,
  fetchPluginGovernance,
  fetchPluginMemories,
  formatPluginOrgError,
  isPluginOrgUnavailable,
  makeIdempotencyKey,
  managePluginIdentity,
  reorchestratePluginFlow,
  setPluginMemberRole,
  startPluginFlow,
  stopPluginFlow,
  supplyPluginFlow,
  togglePluginFlow,
  type GanglionDefinition,
  type PluginFlowCase,
  type PluginFlowDefinition,
  type PluginFlowsData,
} from "../lib/zhimai-plugin-org";

const modes = {
  draft: { icon: FilePenLine, name: "起草拟稿" },
  compute: { icon: Calculator, name: "规则核算" },
  gate: { icon: ShieldCheck, name: "人工核验" },
};
const status = (plan: Plan) => !plan.enabled ? "已暂停" : plan.blocked.length ? "待指派" : "运行中";

const ROLE_IP_ALIAS: Record<string, string> = {
  ops: "ops", ceo: "ops", pm: "ops", lead: "ops", manager: "ops",
  risk: "risk", qa: "risk", legal: "risk", security: "risk",
  finance: "finance", cfo: "finance", accounting: "finance",
  product: "product", engineer: "product", cto: "product",
  creative: "creative", cmo: "creative", designer: "creative", content: "creative",
  live: "live", host: "live", stream: "live",
  media: "media", researcher: "media", analyst: "media", growth: "media",
  care: "care", support: "care", cs: "care", service: "care",
  logistics: "logistics", devops: "logistics", fulfillment: "logistics",
};

const ROLE_CAST: ReadonlyArray<{
  key: string;
  label: string;
  halo: string;
}> = [
  { key: "ops", label: "运营总助", halo: "rgba(200, 138, 30, 0.11)" },
  { key: "risk", label: "商务风控", halo: "rgba(51, 86, 223, 0.1)" },
  { key: "finance", label: "财务复核", halo: "rgba(37, 112, 82, 0.1)" },
  { key: "product", label: "商品运营", halo: "rgba(216, 80, 56, 0.1)" },
  { key: "creative", label: "内容策划", halo: "rgba(217, 107, 31, 0.1)" },
  { key: "live", label: "直播运营", halo: "rgba(217, 72, 121, 0.1)" },
  { key: "media", label: "投放分析师", halo: "rgba(107, 73, 212, 0.1)" },
  { key: "care", label: "客服售后", halo: "rgba(15, 140, 139, 0.1)" },
  { key: "logistics", label: "仓配履约", halo: "rgba(45, 104, 184, 0.1)" },
];

const SCENE_NAMES: Record<string, string> = {
  admit: "准入与充值",
  creative: "成片与投放",
  live: "直播异常与验证",
  return: "退款与经营贡献",
  trade: "经营全程",
};

const STEP_KIND_NAMES: Record<string, string> = {
  checked: "规则核对",
  confirmed: "人工确认",
  draft: "拟稿提交",
  need: "补充资料",
  review: "核验门禁",
};

function roleLabel(roleKey?: string | null, displayName?: string | null): string {
  const clean = displayName?.trim();
  if (clean && !/^[a-z0-9_-]+$/i.test(clean)) return clean;
  const norm = (roleKey ?? "").trim().toLowerCase();
  const mapped = ROLE_IP_ALIAS[norm] ?? norm;
  const found = ROLE_CAST.find((r) => r.key === mapped);
  if (found) return found.label;
  if (norm === "org") return "组织公共";
  return clean || "综合神经元";
}

function roleHalo(roleKey?: string | null): string {
  const norm = (roleKey ?? "").trim().toLowerCase();
  const mapped = ROLE_IP_ALIAS[norm] ?? norm;
  return ROLE_CAST.find((r) => r.key === mapped)?.halo ?? "rgba(51, 73, 199, 0.08)";
}

function sceneLabel(scene?: string | null, defs?: PluginFlowDefinition[]): string {
  const key = (scene ?? "").trim();
  const fromDef = defs?.find((d) => d.scene === key)?.name;
  if (fromDef) return fromDef;
  const mapped = SCENE_NAMES[key.toLowerCase()];
  if (mapped) return mapped;
  return key && !/^[a-z0-9_-]+$/i.test(key) ? key : "业务流程";
}

function actorLabel(userId?: string | null): string {
  const clean = (userId ?? "").trim();
  if (!clean || clean === "local-board") return "本机管理员";
  return clean;
}

function cleanStepSummary(text?: string | null, ganglion = false): string {
  if (!text) return "";
  const summary = text
    .replace(/^[A-Z]\d{2,3}\s+/g, "")
    .replace(/【([^】/]+)\/[A-Z]\d{2,3}】/g, "【$1】")
    .trim();
  return summary.startsWith("待起草（请调用 zhimai_flow_read ")
    ? ganglion ? "等待主协调神经元汇总并提交成果。" : "等待 AI神经元起草，可重试或手动提交。"
    : summary;
}

const SPRING_TAB = { type: "spring" as const, stiffness: 420, damping: 32, mass: 0.7 };
const EASE_OUT_SMOOTH: [number, number, number, number] = [0.22, 1, 0.36, 1];

function RoleIpAvatar({
  roleKey,
  name,
  size = 36,
  working = false,
  waiting = false,
  still = false,
  muted = false,
}: {
  roleKey?: string | null;
  name?: string;
  size?: number;
  working?: boolean;
  waiting?: boolean;
  still?: boolean;
  muted?: boolean;
}) {
  const normalized = (roleKey ?? "").trim().toLowerCase();
  const mapped = ROLE_IP_ALIAS[normalized] ?? normalized;
  if (hasZhimaiPortrait(mapped)) {
    return (
      <ZhimaiPortrait
        role={mapped}
        size={size}
        working={working}
        waiting={waiting}
        motion={still ? "still" : "auto"}
        muted={muted}
      />
    );
  }
  return (
    <AgentAvatar
      agent={{ id: roleKey ?? name, name: name ?? roleKey ?? "神经元" }}
      size={size <= 24 ? 24 : size <= 32 ? 32 : 40}
      muted={muted}
    />
  );
}

function caseStateMeta(item: PluginFlowCase): { label: string; dotClass: string; textClass: string } {
  if (item.collaborationPhase) {
    const label = { queued: "待执行", review: "待复核", decision: "待决策", accepted: "已验收", closed: "已自动交付" }[item.collaborationPhase];
    return { label, dotClass: "bg-emerald-500", textClass: "text-emerald-700 dark:text-emerald-300" };
  }
  if (item.state === "need") return { label: "待补资料", dotClass: "bg-amber-500", textClass: "text-amber-700 dark:text-amber-300" };
  if (item.state === "review") return { label: "待核验", dotClass: "bg-blue-500", textClass: "text-blue-700 dark:text-blue-300" };
  if (item.state === "draft_pending") return { label: "起草中", dotClass: "bg-indigo-500", textClass: "text-indigo-700 dark:text-indigo-300" };
  if (item.state === "stopped") return { label: "已中止", dotClass: "bg-muted-foreground/60", textClass: "text-muted-foreground" };
  if (item.state === "done") {
    if (item.manualTransfer) return { label: "已转人工", dotClass: "bg-muted-foreground", textClass: "text-muted-foreground" };
    if (item.delivery?.decision === "accept") return { label: "已签收", dotClass: "bg-emerald-500", textClass: "text-emerald-700 dark:text-emerald-300" };
    if (item.delivery?.decision === "return") return { label: "已退回", dotClass: "bg-destructive", textClass: "text-destructive" };
    return { label: "待验收", dotClass: "bg-emerald-500", textClass: "text-emerald-700 dark:text-emerald-300" };
  }
  return { label: "进行中", dotClass: "bg-muted-foreground", textClass: "text-muted-foreground" };
}

function Procedure({ plan }: { plan: Plan }) {
  const [reviewOnly, filter] = useState(false);
  const reviews = plan.steps.filter(s => s.review).length;
  const handoffs = plan.steps.filter((s, i) => i && s.agentId !== plan.steps[i - 1]?.agentId).length;
  return (
    <section aria-label="执行步骤" className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <GitPullRequest className="size-4 text-muted-foreground" />
          执行顺序 <span className="text-xs text-muted-foreground">{plan.steps.length} 步 · {handoffs} 次交接</span>
        </h3>
        <Button variant={reviewOnly ? "secondary" : "ghost"} size="sm"
          aria-pressed={reviewOnly} onClick={() => filter(!reviewOnly)}>
          <ShieldCheck />只看人工核验 · {reviews}
        </Button>
      </div>
      <ol className="divide-y divide-border/50">
        {plan.steps.map((step, index) => {
          if (reviewOnly && !step.review) return null;
          const prev = plan.steps[index - 1];
          const mode = modes[step.mode];
          return (
            <li key={step.code}>
              {!reviewOnly && prev && prev.agentId !== step.agentId && (
                <div className="flex items-center gap-2 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                  交接 · {prev.roleName}<ArrowRight className="size-3" aria-hidden />{step.roleName}
                </div>
              )}
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg px-2 py-3 hover:bg-accent/50 focus-visible:outline-ring">
                  <span className="text-xs tabular-nums text-muted-foreground">{String(index + 1).padStart(2, "0")}</span>
                  <AgentAvatar agent={{ id: step.agentId, name: step.roleName }} size={32} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{step.name}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{step.roleName}</div>
                  </div>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <mode.icon className="size-3.5" />{mode.name}{step.review && step.mode !== "gate" ? " · 需核验" : ""}
                  </span>
                  <ChevronDown className="size-4 text-muted-foreground transition-transform duration-150 group-open:rotate-180" aria-hidden />
                </summary>
                <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 px-4 pb-4 text-sm leading-relaxed">
                  {[["所需资料", step.input], ["预期交付", step.output], ["验收条件", step.check]].map(([k, v]) =>
                    <div className="contents" key={k}><dt className="text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}
                </dl>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function RegistryPage({ companyId }: { companyId: string }) {
  const path = "/companies/" + companyId + "/business-flows";
  const queryKey = ["business-flows", companyId];
  const client = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const scene = search.get("scene");
  const query = useQuery({
    queryKey, queryFn: () => api.get<Registry>(path), refetchInterval: 30000,
  });
  const plans = query.data?.companyId === companyId ? query.data.plans : [];
  const plan = plans.find(p => p.scene === scene) ?? plans[0];
  const save = useMutation({
    mutationFn: ({ plan, change }: { plan: Plan; change: "enabled" | "requireSource" }) =>
      api.patch<Registry>(path + "/" + plan.id, {
        rev: plan.rev, enabled: plan.enabled, requireSource: plan.requireSource, [change]: !plan[change],
      }),
    onSuccess: (next) => client.setQueryData(queryKey, next),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  const allSteps = plans.flatMap(p => p.steps);
  const seats = new Set(allSteps.map(s => s.agentId)).size;
  const busy = save.isPending || query.isError;
  return (
    <main className="mx-auto w-full max-w-6xl px-5 py-7 sm:px-8">
      <header className="flex items-center justify-between gap-4 border-b border-border/60 pb-5">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><Workflow className="size-5" />业务流程</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {plans.length ? `${plans.length} 条标准流程 · ${allSteps.length} 个环节 · ${seats} 个神经元` : "管理你名下的神经元与标准流程"}
          </p>
        </div>
        <Button variant="ghost" size="sm" disabled={query.isFetching || save.isPending}
          onClick={() => { save.reset(); void query.refetch(); }}><RefreshCw />刷新</Button>
      </header>
      {query.isPending && <p role="status" className="flex gap-2 py-6 text-sm"><Loader2 className="size-4 animate-spin" />正在读取组织流程…</p>}
      {query.isRefetchError && query.data?.companyId === companyId && (
        <p role="status" className="py-4 text-sm text-muted-foreground">刷新失败，当前显示上次读取的流程。请刷新后再修改策略。</p>
      )}
      {query.isLoadingError && <p role="alert" className="py-4 text-sm text-destructive">无法读取流程，请确认组织服务已连接并刷新。</p>}
      {!plan && query.isSuccess && <p className="py-6 text-sm text-muted-foreground">当前组织还没有发布业务流程。</p>}
      {plan && <div className="grid items-start gap-8 pt-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label="已发布的业务流程" className="divide-y divide-border/45 lg:sticky lg:top-4">
          {plans.map(p => (
            <button key={p.id} aria-pressed={plan.id === p.id} disabled={save.isPending}
              onClick={() => { setSearch({ scene: p.scene }, { replace: true }); save.reset(); }}
              className="w-full px-3 py-3 text-left transition-colors hover:bg-accent/50 aria-pressed:bg-accent/70">
              <span className="block text-sm font-medium">{p.name}</span>
              <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                {p.enabled && !p.blocked.length ? <CircleCheck className="size-3" /> : <Pause className="size-3" />}
                {status(p)} · {p.steps.length} 步
              </span>
            </button>
          ))}
        </nav>
        <article className="min-w-0 lg:border-l lg:border-border/55 lg:pl-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{plan.name}</h2>
            <span className="text-xs text-muted-foreground">第 {plan.rev} 版策略</span>
          </div>
          <p className="mt-2 max-w-[65ch] text-sm leading-relaxed text-muted-foreground">{plan.detail}</p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button size="sm" variant={plan.enabled ? "outline" : "default"} disabled={busy}
              onClick={() => save.mutate({ plan, change: "enabled" })}>
              {plan.enabled ? <><Pause />暂停派单</> : <><Play />恢复派单</>}
            </Button>
            <Button variant={plan.requireSource ? "secondary" : "outline"} size="sm" aria-pressed={plan.requireSource}
              disabled={busy} onClick={() => save.mutate({ plan, change: "requireSource" })}>
              <FileText />必须引用公司资料 · {plan.requireSource ? "已开启" : "未开启"}
            </Button>
          </div>
          {plan.blocked.length > 0 && <p role="status" className="mt-2 text-sm">神经元暂不可用：{plan.blocked.join("、")}</p>}
          {save.error && <p role="alert" className="mt-2 text-sm text-destructive">策略未保存，请刷新后重试。</p>}
          {save.isSuccess && <p role="status" className="mt-2 text-xs text-muted-foreground">已更新流程策略</p>}
          <ProcedureActivity key={plan.scene} scene={plan.scene} />
          <Procedure key={plan.id} plan={plan} />
        </article>
      </div>}
    </main>
  );
}

function isAccessDenied(error: unknown) {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

function CaseDetailPanel({
  companyId,
  caseId,
  definitions,
  readOnly,
  onMutated,
}: {
  companyId: string;
  caseId: string;
  definitions: PluginFlowDefinition[];
  readOnly: boolean;
  onMutated: () => void;
}) {
  const client = useQueryClient();
  const reduced = useReducedMotion() === true;
  const detailQuery = useQuery({
    queryKey: ["zhimai-plugin-org", "flow-detail", companyId, caseId],
    queryFn: () => fetchPluginFlowDetail(companyId, caseId),
    refetchInterval: 15000,
  });
  const [supplyText, setSupplyText] = useState("");
  const [showCorrect, setShowCorrect] = useState(false);
  const [decision, setDecision] = useState("");
  const [proof, setProof] = useState("");
  const [draftText, setDraftText] = useState("");
  const [deliveryDecision, setDeliveryDecision] = useState<"accept" | "return">("accept");
  const [confirmStop, setConfirmStop] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const detail = detailQuery.data;
  const currentStep = detail?.currentStep ?? null;
  const item = detail?.case;

  useEffect(() => {
    setConfirmStop(false);
    setNotice(null);
    if (currentStep?.options?.length) {
      setDecision(currentStep.options[0]!);
    } else {
      setDecision("通过");
    }
  }, [caseId, item?.rev, currentStep?.code]);

  const refreshAll = () => {
    void client.invalidateQueries({ queryKey: ["zhimai-plugin-org", "flow-detail", companyId, caseId] });
    void client.invalidateQueries({ queryKey: ["zhimai-plugin-org", "flows", companyId] });
    void client.invalidateQueries({ queryKey: ["zhimai-plugin-org", "memories", companyId] });
    onMutated();
  };

  const runAction = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => {
      setSupplyText("");
      setProof("");
      setDraftText("");
      setConfirmStop(false);
      refreshAll();
    },
    onError: (err) => {
      setNotice({ kind: "err", text: formatPluginOrgError(err) });
    },
  });

  if (detailQuery.isPending) {
    return <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取案卷详情…</p>;
  }
  if (!detail || !item || isAccessDenied(detailQuery.error) ||
    (detailQuery.error instanceof ApiError && detailQuery.error.status === 404)) {
    return <p className="py-4 text-sm text-destructive">读取案卷详情失败：{formatPluginOrgError(detailQuery.error)}</p>;
  }

  const stateMeta = caseStateMeta(item);
  const actionsDisabled = readOnly || detailQuery.isRefetchError || runAction.isPending;
  const stepOptions = currentStep?.options?.length ? currentStep.options : ["通过", "退回"];
  const isActive = item.state === "need" || item.state === "review" || item.state === "draft_pending";
  const memberNames = new Map(detail.ganglion?.members.map(member => [member.roleKey, member.displayName]));

  return (
    <motion.article
      key={item.id}
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_OUT_SMOOTH }}
      className="space-y-6 lg:border-l lg:border-border/55 lg:pl-8"
    >
      <div className="flex items-start justify-between gap-4 border-b border-border/50 pb-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-lg font-semibold tracking-tight">{item.name}</h3>
            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${stateMeta.textClass}`}>
              <span className={`size-2 rounded-full ${stateMeta.dotClass}`} aria-hidden />
              {stateMeta.label}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {detail.ganglion ? `神经节 · ${item.definitionVersion}` : sceneLabel(item.scene, definitions)} · 第 {item.rev} 次更新 · {new Date(item.updatedAt).toLocaleString("zh-CN")}
          </p>
          {item.message && <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">{cleanStepSummary(item.message, !!detail.ganglion)}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="ghost" disabled={detailQuery.isFetching} onClick={() => void detailQuery.refetch()}>
            <RefreshCw className="size-3.5" />刷新
          </Button>
          {isActive && (
            !confirmStop ? (
              <Button size="sm" variant="ghost" disabled={actionsDisabled} onClick={() => setConfirmStop(true)}>
                <StopCircle className="size-3.5" />中止
              </Button>
            ) : (
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={actionsDisabled}
                  onClick={() =>
                    runAction.mutate(async () => {
                      await stopPluginFlow(companyId, {
                        caseId: item.id,
                        expectedRev: item.rev,
                        idempotencyKey: makeIdempotencyKey("stop"),
                      });
                      setNotice({ kind: "ok", text: "案卷已中止。" });
                    })
                  }
                >
                  确认中止
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmStop(false)}>取消</Button>
              </div>
            )
          )}
        </div>
      </div>

      {detailQuery.isRefetchError && (
        <p role="status" className="text-sm text-muted-foreground">详情刷新失败，当前显示上次读取的记录，请稍后刷新。</p>
      )}

      {detail.ganglion && (
        <div className="flex flex-col gap-2 text-sm">
          <p className="flex flex-wrap items-center gap-2 font-medium"><ZhimaiGanglion className="size-6" />
            主协调神经元 · {memberNames.get(detail.ganglion.leadRole) || detail.ganglion.leadRole}
          </p>
          <p className="text-muted-foreground">成员 · {detail.ganglion.memberRoles.map(role => memberNames.get(role) || role).join("、")}</p>
          <details>
            <summary className="cursor-pointer">查看本次协作步骤与验收标准</summary>
            <p className="whitespace-pre-wrap break-words pt-2">{detail.ganglion.sop}</p>
          </details>
        </div>
      )}

      {currentStep && (
        <div
          className="flex items-center gap-4 rounded-2xl p-4"
          style={{ background: roleHalo(currentStep.role) }}
        >
          <RoleIpAvatar
            roleKey={currentStep.role}
            name={roleLabel(currentStep.role, currentStep.roleName)}
            size={54}
            working={item.state === "draft_pending"}
            waiting={item.state === "review" || item.state === "need"}
            still={reduced}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-base font-semibold">
                {currentStep.name}
              </span>
              <span className="text-xs text-muted-foreground">
                {memberNames.get(currentStep.role) || roleLabel(currentStep.role, currentStep.roleName)} · {modes[currentStep.mode]?.name ?? "协同处理"}
              </span>
            </div>
            {currentStep.output && <p className="text-xs leading-relaxed text-muted-foreground">预期成果：{currentStep.output}</p>}
            {currentStep.check && <p className="text-xs leading-relaxed text-muted-foreground">核验要点：{currentStep.check}</p>}
          </div>
        </div>
      )}

      {notice && (
        <p role="status" className={`text-sm font-medium ${notice.kind === "err" ? "text-destructive" : "text-emerald-700 dark:text-emerald-300"}`}>
          {notice.text}
        </p>
      )}

      {!detail.ganglion && item.state === "need" && (
        <div className="space-y-3 rounded-2xl bg-muted/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold">补充所需资料</span>
            {item.materialKeys.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setShowCorrect((v) => !v)}>
                {showCorrect ? "收起已录入项" : `查看已录入项（${item.materialKeys.length}）`}
              </Button>
            )}
          </div>
          {showCorrect && item.materialKeys.length > 0 && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              已录入字段（重复填写同名字段即可更正）：{item.materialKeys.join("、")}
            </p>
          )}
          {currentStep && currentStep.requiredFields.length > 0 && (
            <p className="text-xs text-muted-foreground">
              本环节必填：{currentStep.requiredFields.join("、")}
            </p>
          )}
          <textarea
            className="w-full rounded-xl bg-background/90 p-3 text-sm leading-relaxed ring-1 ring-border/70 focus:outline-none focus:ring-2 focus:ring-primary/50"
            rows={4}
            placeholder={"每行按「字段=内容」填写，例如：\n订单编号=20261224001\n问题类型=外盒压损咨询补发"}
            value={supplyText}
            onChange={(e) => setSupplyText(e.target.value)}
          />
          <Button
            size="sm"
            disabled={actionsDisabled || !supplyText.trim()}
            onClick={() =>
              runAction.mutate(async () => {
                await supplyPluginFlow(companyId, {
                  caseId: item.id,
                  expectedRev: item.rev,
                  inputText: supplyText.trim(),
                  idempotencyKey: makeIdempotencyKey("supply"),
                });
                setNotice({ kind: "ok", text: "资料已提交，流程已自动推进。" });
              })
            }
          >
            提交补充资料
          </Button>
        </div>
      )}

      {!detail.ganglion && item.state === "review" && (
        <div className="space-y-3 rounded-2xl bg-muted/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold">选择核验结论</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={actionsDisabled}
              onClick={() =>
                runAction.mutate(async () => {
                  const res = await reorchestratePluginFlow(companyId, item.id);
                  setNotice({ kind: "ok", text: res.orchestrated ? "已重新发送协作确认提醒。" : "当前无需重发提醒。" });
                })
              }
            >
              <RotateCcw className="size-3.5" />重发提醒
            </Button>
          </div>
          <div className="inline-flex flex-wrap gap-1.5 rounded-full bg-background/80 p-1 ring-1 ring-border/60">
            {stepOptions.map((opt) => {
              const active = decision === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setDecision(opt)}
                  className={`relative z-10 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ${active ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {active && (
                    <motion.span
                      layoutId={`gate-opt-${item.id}`}
                      transition={reduced ? { duration: 0 } : SPRING_TAB}
                      className="absolute inset-0 -z-10 rounded-full bg-primary shadow-xs"
                    />
                  )}
                  {opt}
                </button>
              );
            })}
          </div>
          <textarea
            className="w-full rounded-xl bg-background/90 p-3 text-sm leading-relaxed ring-1 ring-border/70 focus:outline-none focus:ring-2 focus:ring-primary/50"
            rows={2}
            placeholder="请填写至少 5 个字的核验依据（请勿录入明文账号、金额或密钥）"
            value={proof}
            onChange={(e) => setProof(e.target.value)}
          />
          <Button
            size="sm"
            disabled={actionsDisabled || proof.trim().length < 5}
            onClick={() =>
              runAction.mutate(async () => {
                await confirmPluginFlow(companyId, {
                  caseId: item.id,
                  expectedRev: item.rev,
                  decision,
                  proof: proof.trim(),
                  idempotencyKey: makeIdempotencyKey("confirm"),
                });
                setNotice({ kind: "ok", text: `已确认结论：${decision}` });
              })
            }
          >
            确认并推进
          </Button>
        </div>
      )}

      {!detail.ganglion && item.state === "draft_pending" && (
        <div className="space-y-3 rounded-2xl bg-muted/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold">等待 AI神经元起草，可重试或手动提交。</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={actionsDisabled}
              onClick={() =>
                runAction.mutate(async () => {
                  const res = await reorchestratePluginFlow(companyId, item.id);
                  setNotice({ kind: "ok", text: res.orchestrated ? "已重新唤醒对应的 AI神经元继续起草。" : "当前无需重新唤醒。" });
                })
              }
            >
              <RotateCcw className="size-3.5" />重新唤醒 AI神经元
            </Button>
          </div>
          <textarea
            className="w-full rounded-xl bg-background/90 p-3 text-sm leading-relaxed ring-1 ring-border/70 focus:outline-none focus:ring-2 focus:ring-primary/50"
            rows={3}
            placeholder="如需人工接管，在此输入脱敏初审意见并提交…"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
          />
          <Button
            size="sm"
            disabled={actionsDisabled || !draftText.trim()}
            onClick={() =>
              runAction.mutate(async () => {
                await draftPluginFlow(companyId, {
                  caseId: item.id,
                  expectedRev: item.rev,
                  draftText: draftText.trim(),
                  idempotencyKey: makeIdempotencyKey("draft"),
                });
                setNotice({ kind: "ok", text: "草稿已提交并流转至下一环节。" });
              })
            }
          >
            提交草稿并推进
          </Button>
        </div>
      )}

      {item.state === "done" && !item.delivery && !item.manualTransfer && (
        <div className="space-y-3 rounded-2xl bg-muted/30 p-4">
          <span className="text-sm font-semibold">最终验收（签收后自动沉淀为团队经验）</span>
          <div className="flex gap-2">
            <Button size="sm" variant={deliveryDecision === "accept" ? "default" : "ghost"} onClick={() => setDeliveryDecision("accept")}>
              <CheckCircle2 className="size-3.5" />验收签收
            </Button>
            <Button size="sm" variant={deliveryDecision === "return" ? "destructive" : "ghost"} onClick={() => setDeliveryDecision("return")}>
              退回整改
            </Button>
          </div>
          <textarea
            className="w-full rounded-xl bg-background/90 p-3 text-sm leading-relaxed ring-1 ring-border/70 focus:outline-none focus:ring-2 focus:ring-primary/50"
            rows={2}
            placeholder="请填写至少 5 个字的验收总结或退回说明…"
            value={proof}
            onChange={(e) => setProof(e.target.value)}
          />
          <Button
            size="sm"
            disabled={actionsDisabled || proof.trim().length < 5}
            onClick={() =>
              runAction.mutate(async () => {
                await deliverPluginFlow(companyId, {
                  caseId: item.id,
                  expectedRev: item.rev,
                  decision: deliveryDecision,
                  proof: proof.trim(),
                  idempotencyKey: makeIdempotencyKey("deliver"),
                });
                setNotice({ kind: "ok", text: deliveryDecision === "accept" ? "已签收并沉淀至团队经验库。" : "已退回案卷。" });
              })
            }
          >
            提交验收结论
          </Button>
        </div>
      )}

      {detail.latestHandoff && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Sparkles className="size-3.5 text-primary/70" />
          <span>最近流转：{cleanStepSummary(detail.latestHandoff.sanitizedSummary, !!detail.ganglion)}</span>
        </div>
      )}

      {detail.steps.length > 0 && (
        <section className="space-y-3 pt-1">
          <h4 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <img src={team} alt="" className="size-5 shrink-0" />
            {detail.ganglion ? "神经节协作记录" : "流程记录"}（{detail.steps.length} 条）
          </h4>
          <ol className="relative space-y-4 border-l border-border/70 pl-6">
            {detail.steps.map((s, idx) => (
              <motion.li
                key={`${s.stepCode}-${idx}`}
                initial={reduced ? false : { opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.2, delay: reduced ? 0 : Math.min(idx * 0.03, 0.2), ease: EASE_OUT_SMOOTH }}
                className="relative"
              >
                <span className="absolute -left-[39px] top-0.5 rounded-full bg-background p-0.5 ring-2 ring-background">
                  <RoleIpAvatar roleKey={s.roleKey} size={26} still />
                </span>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    {memberNames.get(s.roleKey) || roleLabel(s.roleKey)} · {STEP_KIND_NAMES[s.kind] ?? "协同处理"}
                  </span>
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {new Date(s.createdAt).toLocaleString("zh-CN")}
                  </span>
                </div>
                <p className="mt-1 max-w-[62ch] text-sm leading-relaxed text-muted-foreground">
                  {cleanStepSummary(s.sanitizedSummary, !!detail.ganglion)}
                </p>
              </motion.li>
            ))}
          </ol>
        </section>
      )}
    </motion.article>
  );
}

function PluginOrgConsole({ companyId, flowsQuery }: {
  companyId: string;
  flowsQuery: UseQueryResult<PluginFlowsData>;
}) {
  const client = useQueryClient();
  const reduced = useReducedMotion() === true;
  const [search, setSearch] = useSearchParams();
  const initialScene = search.get("scene") ?? "";
  const requestedTab = search.get("tab");
  const tab = requestedTab === "ganglions" || requestedTab === "governance" || requestedTab === "memories" ||
    requestedTab === "definitions" || requestedTab === "sources" || requestedTab === "collaboration" || requestedTab === "cases"
    ? requestedTab : initialScene ? "definitions" : "cases";
  const setTab = (next: typeof tab) => setSearch(next === "cases" ? {} : { tab: next });
  const [stateFilter, setStateFilter] = useState<string>("all");
  const [sceneFilter, setSceneFilter] = useState<string>(initialScene);
  const [selectedCaseId, setSelectedCaseId] = useState<string>("");
  const [showStartForm, setShowStartForm] = useState(false);
  const [startScene, setStartScene] = useState(initialScene);
  const [startSourceId, setStartSourceId] = useState("");
  const [startRefs, setStartRefs] = useState({ customer: "", order: "", product: "", session: "" });
  const [startInput, setStartInput] = useState("");
  const [objective, setObjective] = useState("");
  const [memQuery, setMemQuery] = useState("");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const { status: connectorStatus, copied: copiedConnector, copy: copyConnector } = useCopyAction(2400);

  useEffect(() => {
    if (connectorStatus === "copied") {
      setBanner({ kind: "ok", text: "已复制本地智能体接入配置，请粘贴到桌面端或本机智能体工具。" });
    } else if (connectorStatus === "failed") {
      setBanner({ kind: "err", text: "未能复制配置，请检查浏览器的剪贴板权限后重试。" });
    }
  }, [connectorStatus]);

  const copyLocalAgentConnector = () => {
    const base = typeof window !== "undefined" ? window.location.origin : "";
    if (!base) return;
    const snippet = JSON.stringify(
      {
        mcpServers: {
          zhimaiOrg: {
            type: "http",
            url: `${base}/mcp/paperclip`,
          },
        },
      },
      null,
      2,
    );
    void copyConnector(snippet);
  };

  const readOnly = flowsQuery.isRefetchError;
  const govQuery = useQuery({
    queryKey: ["zhimai-plugin-org", "governance", companyId],
    queryFn: () => fetchPluginGovernance(companyId),
    refetchInterval: 60000,
  });
  const memQueryRes = useQuery({
    queryKey: ["zhimai-plugin-org", "memories", companyId, memQuery],
    queryFn: () => fetchPluginMemories(companyId, { query: memQuery.trim() || undefined, limit: 40 }),
    enabled: tab === "memories",
  });
  const session = useAccountSessionQuery();
  const holderId = session.data?.user?.id ?? null;

  const definitions = flowsQuery.data?.definitions ?? [];
  const ganglions = definitions.filter((d): d is GanglionDefinition => !!d.ganglion);
  const groupScenes = new Set(ganglions.map(d => d.scene));
  const blueprints = definitions.filter(d => !d.ganglion && !(managed && d.scene.startsWith("unit_")));
  const startOptions = useMemo(() => managed ? definitions.filter(d => !d.hasCollaboration) : definitions, [definitions]);
  const startDef = startOptions.find(d => d.scene === startScene);
  const sourceBlueprint = blueprints.find(def => def.id === search.get("blueprint"));
  const cases = flowsQuery.data?.cases ?? [];
  // Match the desktop workflow inbox, including completed work awaiting acceptance.
  const pendingCount = cases.filter((item) =>
    item.collaborationPhase ? !["accepted", "closed"].includes(item.collaborationPhase) :
    item.state === "need" || item.state === "draft_pending" || item.state === "review"
    || (item.state === "done" && !item.delivery && !item.manualTransfer),
  ).length;
  const governance = isAccessDenied(govQuery.error) ? undefined : govQuery.data;
  const governanceDisabled = readOnly || !governance || govQuery.isRefetchError;
  const sourceReadFailed = govQuery.isError || governance?.feishuSourcesFailed === true;
  const isAdmin = !!holderId && !!governance?.admins.some(admin => admin.userId === holderId && admin.status === "active");
  const sources = useMemo(() => visibleFlowSources(governance, holderId, isAdmin), [governance, holderId, isAdmin]);
  const now = Date.now();
  const availableSources = showStartForm && tab === "cases" ? sources.filter(source => !unavailableSource(source, now)) : [];
  const hasEntityRef = Object.values(startRefs).some(value => value.trim());
  const invalidSource = !!startSourceId && (governanceDisabled || sourceReadFailed || !availableSources.some(source => source.id === startSourceId));
  const blockedSource = !startDef?.ganglion && (invalidSource || (startDef?.requireSource && !startSourceId && !hasEntityRef));
  const openSources = (def?: PluginFlowDefinition, fromStart = false) => {
    setBanner(null);
    setSearch({ tab: "sources", ...(def ? { blueprint: def.id } : {}), ...(fromStart ? { from: "start" } : {}) });
  };
  const chooseScene = (scene: string) => {
    if (scene !== startScene) setStartSourceId("");
    setStartScene(scene);
  };
  const openStart = (def: PluginFlowDefinition, sourceId = "") => {
    setStartScene(def.scene);
    setStartSourceId(sourceId);
    setShowStartForm(true);
    setTab("cases");
  };
  const readyRoles = new Set(governance?.identities.filter(i => i.status === "active" && i.agentId && i.ownedByCompany !== false).map(i => i.roleKey));
  const blockedGanglion = startDef?.ganglion && (governanceDisabled || startDef.ganglion.memberRoles.some(key => !readyRoles.has(key)));

  const filteredCases = useMemo(() => {
    return cases.filter((c) => {
      const displayState = !c.collaborationPhase ? c.state :
        c.collaborationPhase === "queued" ? "draft_pending" :
        ["accepted", "closed"].includes(c.collaborationPhase) ? "done" : "review";
      if (stateFilter !== "all" && displayState !== stateFilter) return false;
      if (sceneFilter && c.scene !== sceneFilter) return false;
      return true;
    });
  }, [cases, stateFilter, sceneFilter]);

  useEffect(() => {
    if (!startDef && startOptions.length > 0) {
      const enabledDef = startOptions.find((d) => d.enabled) ?? startOptions[0];
      if (enabledDef) setStartScene(enabledDef.scene);
    }
  }, [startOptions, startDef]);

  const invalidateAll = () => {
    void client.invalidateQueries({ queryKey: ["zhimai-plugin-org", "flows", companyId] });
    void client.invalidateQueries({ queryKey: ["zhimai-plugin-org", "governance", companyId] });
    void client.invalidateQueries({ queryKey: ["zhimai-plugin-org", "memories", companyId] });
  };

  const toggleMutation = useMutation({
    mutationFn: (input: { def: PluginFlowDefinition; field: "enabled" | "requireSource" }) =>
      togglePluginFlow(companyId, {
        definitionId: input.def.id,
        [input.field]: !input.def[input.field],
      }),
    onSuccess: (result, { def, field }) => {
      setBanner({ kind: "ok", text: field === "requireSource"
        ? `「${def.name}」引用资料已改为${result.requireSource ? "必选" : "可选"}。`
        : def.ganglion ? `神经节「${def.name}」已${result.enabled ? "恢复" : "暂停"}。` : "流程策略已更新。" });
      invalidateAll();
    },
    onError: (err) => setBanner({ kind: "err", text: formatPluginOrgError(err) }),
  });

  const startMutation = useMutation({
    mutationFn: () => startDef?.ganglion
      ? startPluginFlow(companyId, {
        scene: startDef.scene, version: startDef.version,
        materials: { 目标: objective.trim() }, idempotencyKey: makeIdempotencyKey("start"),
      })
      : startPluginFlow(companyId, {
        scene: startScene,
        referenceSourceId: startSourceId || undefined,
        entityRefs: Object.fromEntries(
          Object.entries(startRefs).filter(([, v]) => v.trim().length > 0).map(([k, v]) => [k, v.trim()]),
        ),
        inputText: startInput.trim() || undefined,
        idempotencyKey: makeIdempotencyKey("start"),
      }),
    onSuccess: (created) => {
      setBanner({ kind: "ok", text: `已发起案卷：${created.case.name}` });
      setShowStartForm(false);
      setStartInput("");
      setObjective("");
      setStartSourceId("");
      setSceneFilter("");
      setStateFilter("all");
      setStartRefs({ customer: "", order: "", product: "", session: "" });
      setSelectedCaseId(created.case.id);
      setTab("cases");
      invalidateAll();
    },
    onError: (err) => setBanner({ kind: "err", text: formatPluginOrgError(err) }),
  });

  const govActionMutation = useMutation({
    mutationFn: async (fn: () => Promise<string>) => fn(),
    onSuccess: (msg) => {
      setBanner({ kind: "ok", text: msg });
      invalidateAll();
    },
    onError: (err) => setBanner({ kind: "err", text: formatPluginOrgError(err) }),
  });

  // A receipt must never send an owner to a different case for acceptance.
  const pinnedCase = search.get("case");
  const activeCase = pinnedCase !== null
    ? filteredCases.find((c) => c.id === pinnedCase)
    : filteredCases.find((c) => c.id === selectedCaseId) ?? filteredCases[0];

  return (
    <main className="mx-auto w-full max-w-6xl px-5 py-7 sm:px-8">
      <header className="flex flex-wrap items-end justify-between gap-4 pb-5">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <img src={civilization} alt="" className="size-9 shrink-0" />
            智脉业务流程
          </h1>
          <p className="mt-1.5 text-sm tabular-nums text-muted-foreground">
            {currentLanguage() === "en" ? (
              <>{ganglions.length} {ganglions.length === 1 ? "team" : "teams"} · {blueprints.length} {blueprints.length === 1 ? "blueprint" : "blueprints"} · {cases.length} {cases.length === 1 ? "case" : "cases"} ({pendingCount} pending) · {governance?.identities.length ?? 0} agents</>
            ) : (
              <>{ganglions.length} 个神经节 · {blueprints.length} 条流程蓝图 · {cases.length} 份案卷（{pendingCount} 份待处理） · {governance?.identities.length ?? 0} 个神经元</>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {tab !== "collaboration" && <Button variant="ghost" size="sm" disabled={flowsQuery.isFetching} onClick={invalidateAll}>
            <RefreshCw className={`size-3.5 ${flowsQuery.isFetching && !reduced ? "animate-spin" : ""}`} />刷新
          </Button>}
          {tab !== "ganglions" && tab !== "collaboration" && <Button size="sm" className="rounded-full px-4" disabled={readOnly} onClick={() => {
            if (tab === "sources" && sourceBlueprint?.enabled) {
              openStart(sourceBlueprint, startScene === sourceBlueprint.scene ? startSourceId : "");
              return;
            }
            if (managed && !startOptions.some(d => d.enabled)) {
              setSearch({tab: "collaboration", view: "groups"});
              return;
            }
            setTab("cases");
            setShowStartForm(tab !== "cases" || !showStartForm);
          }}>
            <Plus className="size-4" />发起新流程
          </Button>}
        </div>
      </header>

      {readOnly && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">流程刷新失败，当前显示上次读取的记录，请稍后刷新。</p>
      )}
      {(tab === "ganglions" || tab === "governance") && govQuery.isError && (
        <p role="alert" className="mb-3 text-sm text-destructive">岗位信息加载失败，请确认组织权限并刷新。</p>
      )}

      <nav className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3.5" aria-label="业务流程视图切换">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-muted/45 p-1">
          {([
            ["cases", `${uiText("业务案卷")} ${cases.length}`, Workflow],
            ["ganglions", "神经节", ZhimaiGanglion],
            ["definitions", `${uiText("流程蓝图")} ${blueprints.length}`, GitPullRequest],
            ["sources", "资料管理", FolderOpen],
            ["collaboration", "人机协同", UsersRound],
            ["governance", "岗位治理", ZhimaiColleague],
            ["memories", "团队经验库", BookOpen],
          ] as const).map(([key, label, Icon]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => { setTab(key); setShowStartForm(false); setBanner(null); }}
                className={`relative z-10 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ${active ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {active && (
                  <motion.span
                    layoutId="web-flows-tab-pill"
                    transition={reduced ? { duration: 0 } : SPRING_TAB}
                    className="absolute inset-0 -z-10 rounded-full bg-background shadow-xs"
                  />
                )}
                <Icon className="size-3.5" />
                {uiText(label)}
              </button>
            );
          })}
        </div>
      </nav>

      {banner && (
        <motion.p
          role="status"
          initial={reduced ? false : { opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: EASE_OUT_SMOOTH }}
          className={`mt-4 text-sm font-medium ${banner.kind === "err" ? "text-destructive" : "text-emerald-700 dark:text-emerald-300"}`}
        >
          {banner.text}
        </motion.p>
      )}

      <AnimatePresence initial={false}>
        {tab === "cases" && showStartForm && (
          <motion.section
            initial={reduced ? false : { opacity: 0, y: -8, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? undefined : { opacity: 0, y: -6, scale: 0.99 }}
            transition={{ duration: 0.22, ease: EASE_OUT_SMOOTH }}
            className="mt-5 space-y-4 rounded-2xl bg-muted/30 p-5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">{startDef?.ganglion ? "向神经节下达目标" : "发起新业务流程"}</h2>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">选择神经节或流程蓝图</span>
              <div className="flex flex-wrap gap-2" role="group" aria-label="选择业务场景">
                {startOptions.filter((d) => d.enabled).map((d) => {
                  const active = startScene === d.scene;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => chooseScene(d.scene)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ${active ? "bg-primary text-primary-foreground shadow-xs" : "bg-background/85 text-foreground hover:bg-background"}`}
                    >
                      {d.name} · {d.ganglion ? `神经节，${d.ganglion.memberRoles.length} 个成员` : `${d.stepCount} 步`}
                    </button>
                  );
                })}
              </div>
            </div>

            {startDef?.ganglion ? (
              <label className="flex flex-col gap-2 text-sm">
                业务目标（必填，最多 500 字）
                <span className="text-muted-foreground">{startDef.ganglion.mission}</span>
                <Textarea name="objective" rows={4} maxLength={500} required value={objective}
                  placeholder="希望得到什么结果？可以直接描述目标和交付要求。"
                  onChange={event => setObjective(event.target.value)} />
                {blockedGanglion && <span role="status">请检查岗位治理中的成员绑定和启用状态。</span>}
              </label>
            ) : <>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="flow-reference" className="text-sm font-medium">
                  引用资料（{startDef?.requireSource ? "必选" : "可选"}）
                </label>
                <Button size="sm" variant="ghost" onClick={() => openSources(startDef, true)}><FolderOpen />管理资料</Button>
              </div>
              <NativeSelect id="flow-reference" name="referenceSourceId" className="text-base md:text-sm"
                value={startSourceId} onChange={event => setStartSourceId(event.target.value)}>
                <option value="">{startDef?.requireSource ? "请选择资料，或填写下方业务信息匹配" : "暂不关联"}</option>
                {invalidSource && <option value={startSourceId} disabled>所选资料已不可用，请重新选择</option>}
                {!governanceDisabled && !sourceReadFailed && availableSources.map(source => (
                  <option key={source.id} value={source.id}>{source.title || "飞书资料"}（第 {source.rev} 版）</option>
                ))}
              </NativeSelect>
              {sourceReadFailed ? <p role="alert" className="text-sm text-destructive">资料读取失败，请检查权限后刷新。</p>
                : govQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">正在读取资料…</p>
                : !availableSources.length && <p className="text-sm text-muted-foreground">暂无可用资料，可在「管理资料」中查看接入和同步状态。</p>}
              {startDef?.requireSource && <p className="text-sm text-muted-foreground">
                未选资料时，客户、订单、商品或直播场次中至少有一项须匹配到已授权的有效资料。
              </p>}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-4">
              {([
                ["customer", "客户名称或编号"],
                ["order", "订单编号"],
                ["product", "商品名称或编号"],
                ["session", "直播场次"],
              ] as const).map(([key, label]) => (
                <input
                  key={key}
                  className="rounded-xl bg-background/90 px-3 py-2 text-sm ring-1 ring-border/70 focus:outline-none focus:ring-2 focus:ring-primary/50"
                  name={key} aria-label={label}
                  placeholder={`${label}（选填）`}
                  value={startRefs[key]}
                  onChange={(e) => setStartRefs((prev) => ({ ...prev, [key]: e.target.value }))}
                />
              ))}
            </div>
            <textarea
              className="w-full rounded-xl bg-background/90 p-3 text-sm leading-relaxed ring-1 ring-border/70 focus:outline-none focus:ring-2 focus:ring-primary/50"
              rows={3}
              placeholder={"补充初始资料（每行按「字段=内容」填写）：\n渠道=抖音\n需求摘要=年货节专场复盘与排期"}
              value={startInput}
              onChange={(e) => setStartInput(e.target.value)}
            />
            </>}
            {!startDef?.enabled && <p role="status" className="text-sm">请选择已启用的神经节或流程蓝图。</p>}
            <footer className="flex items-center justify-between gap-3">
              <Button size="sm" variant="ghost" onClick={() => setShowStartForm(false)}>收起</Button>
              <Button size="sm" disabled={readOnly || startMutation.isPending || !startDef?.enabled || blockedGanglion || blockedSource || (!!startDef.ganglion && !objective.trim())} onClick={() => startMutation.mutate()}>
                {startMutation.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                {startDef?.ganglion ? "确认下达" : "确认发起"}
              </Button>
            </footer>
          </motion.section>
        )}
      </AnimatePresence>

      <AnimatePresence mode="wait">
        {tab === "cases" && (
          <motion.section
            key="tab-cases"
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: EASE_OUT_SMOOTH }}
            className="mt-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex flex-wrap items-center gap-0.5 rounded-full bg-muted/40 p-0.5">
                {(["all", "need", "review", "draft_pending", "done", "stopped"] as const).map((st) => {
                  const active = stateFilter === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setStateFilter(st)}
                      className={`relative z-10 rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 ${active ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                    >
                      {active && (
                        <motion.span
                          layoutId="web-flows-state-pill"
                          transition={reduced ? { duration: 0 } : SPRING_TAB}
                          className="absolute inset-0 -z-10 rounded-full bg-background shadow-xs"
                        />
                      )}
                      {st === "all" ? "全部" : st === "need" ? "待补资料" : st === "review" ? "待核验" : st === "draft_pending" ? "起草中" : st === "done" ? "已完成" : "已中止"}
                    </button>
                  );
                })}
              </div>

              {definitions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按业务场景筛选">
                  <button
                    type="button"
                    aria-pressed={sceneFilter === ""}
                    onClick={() => {
                      setSceneFilter("");
                      setSearch({}, { replace: true });
                    }}
                    className={`rounded-full px-2.5 py-1 text-xs transition-colors ${sceneFilter === "" ? "bg-foreground/10 font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    全部场景
                  </button>
                  {definitions.map((d) => {
                    const active = sceneFilter === d.scene;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          const next = active ? "" : d.scene;
                          setSceneFilter(next);
                          if (next) setSearch({ tab: "cases", scene: next }, { replace: true });
                          else setSearch({}, { replace: true });
                        }}
                        className={`rounded-full px-2.5 py-1 text-xs transition-colors ${active ? "bg-foreground/10 font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        {d.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {filteredCases.length === 0 ? (
              <div className="py-12 text-center">
                <p className="text-sm font-medium text-foreground">当前筛选下没有匹配的案卷</p>
                <p className="mt-1 text-xs text-muted-foreground">点击右上角「发起新流程」即可启动协作推进。</p>
              </div>
            ) : (
              <div className="grid items-start gap-8 lg:grid-cols-[19rem_minmax(0,1fr)]">
                <div className="divide-y divide-border/45">
                  {filteredCases.map((item, idx) => {
                    const meta = caseStateMeta(item);
                    const active = activeCase?.id === item.id;
                    return (
                      <motion.button
                        key={item.id}
                        type="button"
                        initial={reduced ? false : { opacity: 0, y: 5 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.18, delay: reduced ? 0 : Math.min(idx * 0.025, 0.16), ease: EASE_OUT_SMOOTH }}
                        onClick={() => {
                          setSelectedCaseId(item.id);
                          if (pinnedCase !== null) setSearch({tab: "cases", case: item.id});
                        }}
                        className={`relative w-full py-3.5 pl-4 pr-2.5 text-left transition-colors duration-150 ${active ? "bg-accent/45" : "hover:bg-accent/25"}`}
                      >
                        {active && (
                          <motion.span
                            layoutId="web-case-rail"
                            transition={reduced ? { duration: 0 } : SPRING_TAB}
                            className="absolute inset-y-2.5 left-0 w-[3px] rounded-full bg-primary"
                          />
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">{item.name}</span>
                          <span className={`inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium ${meta.textClass}`}>
                            <span className={`size-1.5 rounded-full ${meta.dotClass}`} aria-hidden />
                            {meta.label}
                          </span>
                        </div>
                        <div className="mt-1 text-xs tabular-nums text-muted-foreground">
                          {new Date(item.updatedAt).toLocaleString("zh-CN")}
                        </div>
                        {item.message && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{cleanStepSummary(item.message, groupScenes.has(item.scene))}</p>}
                      </motion.button>
                    );
                  })}
                </div>
                <div className="min-w-0">
                  {pinnedCase !== null && !activeCase ? (
                    <p role="status" className="py-4 text-sm text-muted-foreground">当前列表中没有这份案卷，请核对组织和筛选条件。</p>
                  ) : activeCase?.collaborationPhase ? (
                    <section className="space-y-3 py-4">
                      <h3 className="font-semibold">{activeCase.name} · {caseStateMeta(activeCase).label}</h3>
                      <p className="text-sm text-muted-foreground">任务 #{activeCase.id.slice(0, 8).toUpperCase()} · 在人机协同中查看岗位交付、复核和验收记录。</p>
                      <Button size="sm" onClick={() => setSearch({tab:"collaboration", task:activeCase.id})}>查看协同任务<ArrowRight /></Button>
                    </section>
                  ) : activeCase && (
                    <CaseDetailPanel
                      key={activeCase.id}
                      companyId={companyId}
                      caseId={activeCase.id}
                      definitions={definitions}
                      readOnly={readOnly}
                      onMutated={invalidateAll}
                    />
                  )}
                </div>
              </div>
            )}
          </motion.section>
        )}

        {tab === "collaboration" && (
          <section key={`collaboration-${companyId}`} aria-label="人机协同">
            {managed || rehearsalBoard(companyId) ? (
              <ManagedCollaboration key={search.toString()} companyId={companyId} onChanged={invalidateAll}
                assistantRequested={search.get("assistant")==="1"} taskId={search.get("task")} groupView={search.get("view")==="groups"} edit={search.get("edit")} start={search.get("start")} />
            ) : govQuery.isError ? (
              <p role="alert" className="mt-5 text-sm">岗位信息加载失败，请确认组织权限。<Button variant="ghost" onClick={() => void govQuery.refetch()}>重试</Button></p>
            ) : (
              <CompanyAssignments companyId={companyId} governance={governance} ganglions={ganglions}
                cases={cases} caseLabel={c => caseStateMeta(c).label}
                avatar={(key, name) => <RoleIpAvatar roleKey={key} name={name} size={32} still />}
                onStart={def => openStart(def)}
                onOpen={item => {
                  setShowStartForm(false);
                  setSceneFilter("");
                  setStateFilter("all");
                  setSelectedCaseId(item.id);
                  setTab("cases");
                }}
                disabled={governanceDisabled || govActionMutation.isPending} isAdmin={isAdmin}
                assign={(userId,roleKey,grant) => govActionMutation.mutate(async () => {
                  await setPluginMemberRole(companyId, { userId, roleKey, action: grant ? "grant" : "revoke" });
                  return grant ? "已分配岗位" : "已解除任职";
                })} />
            )}
          </section>
        )}

        {tab === "ganglions" && (
          <GanglionManager key="tab-ganglions" companyId={companyId} definitions={ganglions}
            governance={governance} isAdmin={isAdmin} disabled={governanceDisabled || toggleMutation.isPending}
            onGovernance={() => setTab("governance")}
            onConfigure={managed ? def => setSearch({tab:"collaboration", edit:def?.scene ?? "new"}) : undefined}
            onStart={def => def.hasCollaboration ? setSearch({tab:"collaboration", start:def.scene}) : openStart(def)}
            onToggle={def => toggleMutation.mutate({ def, field: "enabled" })}
            onSaved={text => { setBanner({ kind: "ok", text }); invalidateAll(); }} />
        )}

        {tab === "sources" && (
          <FlowSourceManager key={`tab-sources-${companyId}-${holderId}`} companyId={companyId} governance={governance} sources={sources}
            loading={govQuery.isPending} failed={sourceReadFailed} isAdmin={isAdmin}
            disabled={governanceDisabled || sourceReadFailed || toggleMutation.isPending}
            blueprint={sourceBlueprint} fromStart={search.get("from") === "start"}
            onBack={() => {
              if (search.get("from") === "start" && sourceBlueprint) {
                chooseScene(sourceBlueprint.scene);
                setShowStartForm(true);
                setTab("cases");
              } else setTab("definitions");
            }}
            onToggle={def => toggleMutation.mutate({ def, field: "requireSource" })}
            onSelect={openStart} onChanged={message => { setBanner(message); invalidateAll(); }} />
        )}

        {tab === "definitions" && (
          <motion.section
            key="tab-definitions"
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: EASE_OUT_SMOOTH }}
            className="mt-6"
          >
            {blueprints.length === 0 ? (
              <div className="py-12 text-center">
                <p className="text-sm font-medium">当前组织尚未导入业务流程模板</p>
                <p className="mt-1 text-xs text-muted-foreground">完成组织初始化后，标准业务流程将自动呈现在此。</p>
              </div>
            ) : (
              <div className="divide-y divide-border/55">
                {blueprints.map((def, idx) => (
                  <motion.article
                    key={def.id}
                    initial={reduced ? false : { opacity: 0, y: 5 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.18, delay: reduced ? 0 : Math.min(idx * 0.03, 0.18), ease: EASE_OUT_SMOOTH }}
                    className="flex flex-col gap-4 py-5 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-3">
                        <h2 className="text-base font-semibold">{def.name}</h2>
                        <span className="text-xs tabular-nums text-muted-foreground">
                          共 {def.stepCount} 步 · 第 {def.rev} 版策略
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span className={`size-1.5 rounded-full ${def.enabled ? "bg-emerald-500" : "bg-muted-foreground/50"}`} aria-hidden />
                          {def.enabled ? "运行中" : "已暂停"}
                        </span>
                        <span className="text-xs text-muted-foreground">引用资料{def.requireSource ? "必选" : "可选"}</span>
                      </div>
                      {def.detail && <p className="max-w-[65ch] text-sm leading-relaxed text-muted-foreground">{def.detail}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={readOnly || toggleMutation.isPending}
                        onClick={() => toggleMutation.mutate({ def, field: "enabled" })}
                      >
                        {def.enabled ? <><Pause className="size-3.5" />暂停派单</> : <><Play className="size-3.5" />恢复派单</>}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`管理${def.name}的资料`}
                        onClick={() => openSources(def)}
                      >
                        <FolderOpen className="size-3.5" />管理资料
                      </Button>
                      <Button
                        size="sm"
                        className="rounded-full px-3.5"
                        variant="outline"
                        disabled={readOnly || !def.enabled}
                        onClick={() => openStart(def)}
                      >
                        发起流程 <ArrowRight className="size-3.5" />
                      </Button>
                    </div>
                  </motion.article>
                ))}
              </div>
            )}
          </motion.section>
        )}

        {tab === "governance" && (
          <motion.section
            key="tab-governance"
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: EASE_OUT_SMOOTH }}
            className="mt-6 space-y-10"
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-semibold">
                    <ZhimaiColleague className="size-8 shrink-0" />
                    岗位治理 · {governance?.identities.length ?? 0} 个神经元
                  </h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    这里管理 AI 神经元的值守状态。人员分工请到“人机协同”设置。
                  </p>
                </div>
                <Button size="sm" variant="ghost" className="rounded-full" onClick={copyLocalAgentConnector}>
                  <Link2 className="size-3.5" />
                  {copiedConnector ? "已复制接入配置" : "复制本地智能体接入配置"}
                </Button>
              </div>

              {(governance?.identities.length ?? 0) === 0 ? (
                <p className="py-6 text-sm text-muted-foreground">尚未注册 AI神经元。</p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {(governance?.identities ?? []).map((id, idx) => {
                    const seatName = roleLabel(id.roleKey, id.displayName);
                    const isOnline = id.status === "active";

                    return (
                      <motion.div
                        key={id.id}
                        initial={reduced ? false : { opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.22, delay: reduced ? 0 : Math.min(idx * 0.025, 0.2), ease: EASE_OUT_SMOOTH }}
                        className="flex flex-col justify-between gap-3 rounded-2xl bg-muted/25 p-4 transition-[transform,background-color] duration-150 hover:-translate-y-0.5 hover:bg-muted/40"
                      >
                        <div className="flex items-center gap-3.5">
                          <div
                            className="flex size-14 shrink-0 items-center justify-center rounded-2xl"
                            style={{ background: roleHalo(id.roleKey) }}
                          >
                            <RoleIpAvatar
                              roleKey={id.roleKey}
                              name={seatName}
                              size={46}
                              still={reduced || !isOnline || !id.agentId}
                              muted={id.status === "paused" || !id.agentId}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold">{seatName}</div>
                            <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                              <span
                                className={`size-1.5 rounded-full ${isOnline && id.agentId ? "bg-emerald-500" : isOnline ? "bg-amber-500" : "bg-muted-foreground/50"}`}
                                aria-hidden
                              />
                              <span>
                                {id.status === "paused" ? "已暂停" : id.agentId ? "在线值守" : "尚未绑定"}
                                {!managed && ` · ${governance?.memberRoles.filter(r => r.roleKey === id.roleKey && r.status === "active").length ?? 0} 人任职`}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={governanceDisabled || govActionMutation.isPending}
                            onClick={() =>
                              govActionMutation.mutate(async () => {
                                await managePluginIdentity(companyId, {
                                  roleKey: id.roleKey,
                                  action: id.status === "paused" ? "resume" : "pause",
                                });
                                return `神经元「${seatName}」已${id.status === "paused" ? "恢复" : "暂停"}。`;
                              })
                            }
                          >
                            {id.status === "paused" ? "恢复" : "暂停"}
                          </Button>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              )}
            </div>

            <Button variant="outline" onClick={() => setTab("collaboration")}><UsersRound />配置人员与 Agent</Button>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/55 pt-7">
              <h2 className="text-base font-semibold">业务资料{governance && ` · ${sources.length}`}</h2>
              <Button size="sm" variant="outline" onClick={() => openSources()}><FolderOpen />管理资料</Button>
            </div>

            <div className="space-y-3 border-t border-border/55 pt-7">
              <h2 className="text-base font-semibold">治理管理员（{governance?.admins.length ?? 0}）</h2>
              <div className="flex flex-wrap gap-2 text-xs">
                {(governance?.admins ?? []).map((a) => (
                  <span key={a.userId} className="inline-flex items-center gap-1.5 rounded-full bg-muted/40 px-3 py-1.5 text-foreground">
                    <span className={`size-1.5 rounded-full ${a.status === "active" ? "bg-emerald-500" : "bg-muted-foreground/50"}`} aria-hidden />
                    {actorLabel(a.userId)} · {a.status === "active" ? "有效管理员" : `已交接给 ${actorLabel(a.handedOverTo)}`}
                  </span>
                ))}
              </div>
            </div>
          </motion.section>
        )}

        {tab === "memories" && (
          <motion.section
            key="tab-memories"
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: EASE_OUT_SMOOTH }}
            className="mt-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full max-w-md">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  className="w-full rounded-full bg-muted/35 py-2 pl-9 pr-4 text-sm ring-1 ring-border/60 focus:outline-none focus:ring-2 focus:ring-primary/50"
                  placeholder="搜索已沉淀的团队经验或复盘依据…"
                  value={memQuery}
                  onChange={(e) => setMemQuery(e.target.value)}
                />
              </div>
              <Button size="sm" variant="ghost" onClick={() => void memQueryRes.refetch()}>
                <RefreshCw className="size-3.5" />刷新
              </Button>
            </div>
            {memQueryRes.isPending && <p className="text-sm text-muted-foreground">正在加载团队经验库…</p>}
            <div className="grid gap-4 md:grid-cols-2">
              {(memQueryRes.data ?? []).map((m, idx) => (
                <motion.article
                  key={m.id}
                  initial={reduced ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2, delay: reduced ? 0 : Math.min(idx * 0.03, 0.18), ease: EASE_OUT_SMOOTH }}
                  className="flex items-start gap-3.5 rounded-r-2xl border-l-[3px] border-primary/45 bg-muted/25 p-4 text-sm transition-colors duration-150 hover:bg-muted/40"
                >
                  <RoleIpAvatar roleKey={m.roleKey} size={38} still />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span>{sceneLabel(m.scene, definitions)} · {roleLabel(m.roleKey)}</span>
                      <span className="tabular-nums">{new Date(m.createdAt).toLocaleDateString("zh-CN")}</span>
                    </div>
                    <p className="mt-1.5 font-medium leading-relaxed text-foreground">{m.summary}</p>
                    {m.rationale && <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">复盘依据：{m.rationale}</p>}
                  </div>
                </motion.article>
              ))}
            </div>
            {memQueryRes.isSuccess && (memQueryRes.data?.length ?? 0) === 0 && (
              <div className="py-12 text-center">
                <p className="text-sm font-medium">暂无匹配的团队经验</p>
                <p className="mt-1 text-xs text-muted-foreground">业务案卷完成签收后，复盘结论会自动沉淀于此。</p>
              </div>
            )}
          </motion.section>
        )}
      </AnimatePresence>
    </main>
  );
}

function UnifiedBusinessFlows({ companyId }: { companyId: string }) {
  const probe = useQuery({
    queryKey: ["zhimai-plugin-org", "flows", companyId],
    queryFn: () => fetchPluginFlows(companyId, { limit: 100 }),
    retry: (count, error) => !isAccessDenied(error) && !isPluginOrgUnavailable(error) && count < 1,
    refetchInterval: (query) => query.state.data === undefined ? false : 20000,
  });

  if (probe.isPending) {
    return (
      <main className="mx-auto w-full max-w-6xl px-5 py-7 sm:px-8">
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />正在加载智脉业务流程…
        </p>
      </main>
    );
  }
  if (isAccessDenied(probe.error)) {
    return (
      <main className="mx-auto max-w-6xl space-y-3 px-5 py-7">
        <p role="alert">当前账号暂无权查看该组织的业务流程，请确认登录状态与授权范围。</p>
        <Button variant="outline" disabled={probe.isFetching} onClick={() => void probe.refetch()}>重新读取</Button>
      </main>
    );
  }
  if (probe.isLoadingError) {
    return <RegistryPage key={`legacy-${companyId}`} companyId={companyId} />;
  }
  return <PluginOrgConsole key={`plugin-${companyId}`} companyId={companyId} flowsQuery={probe} />;
}

export function BusinessFlows() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => { setBreadcrumbs([{ label: "业务流程" }]); }, [setBreadcrumbs]);
  if (!selectedCompanyId) return <p className="p-6 text-sm">请先选择组织</p>;
  return <UnifiedBusinessFlows key={selectedCompanyId} companyId={selectedCompanyId} />;
}
