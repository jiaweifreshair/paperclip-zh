import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowRight, BookOpen, Calculator, CheckCircle2, ChevronDown, CircleCheck,
  FilePenLine, FileText, GitPullRequest, Loader2, Pause, Play, Plus,
  RefreshCw, RotateCcw, ShieldCheck, StopCircle, Users, Workflow,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";
import type { Agent } from "@paperclipai/shared";
import { ApiError, api } from "../api/client";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { Button } from "../components/ui/button";
import { ProcedureActivity } from "../components/ZhimaiCrewBoard";
import { AgentAvatar } from "../components/AgentAvatar";
import { hasZhimaiPortrait, ZhimaiPortrait } from "../components/ZhimaiPortrait";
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
  managePluginIdentity,
  reorchestratePluginFlow,
  setPluginMemberRole,
  startPluginFlow,
  stopPluginFlow,
  supplyPluginFlow,
  syncPluginFeishuDue,
  togglePluginFlow,
  type PluginFlowCase,
  type PluginFlowDefinition,
  type PluginFlowsData,
} from "../lib/zhimai-plugin-org";

const modes = {
  draft: { icon: FilePenLine, name: "AI 起草" },
  compute: { icon: Calculator, name: "规则核算" },
  gate: { icon: ShieldCheck, name: "人工核验" },
};
const status = (plan: Plan) => !plan.enabled ? "已暂停" : plan.blocked.length ? "待绑定" : "已启用";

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
      agent={{ id: roleKey ?? name, name: name ?? roleKey ?? "岗位" }}
      size={size <= 24 ? 24 : size <= 32 ? 32 : 40}
      muted={muted}
    />
  );
}

function makeIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `web-${prefix}-${rand}`;
}

function caseStateBadge(item: PluginFlowCase): { label: string; className: string } {
  if (item.state === "need") return { label: "待补资料", className: "bg-amber-500/15 text-amber-700 dark:text-amber-300" };
  if (item.state === "review") return { label: "待核验", className: "bg-blue-500/15 text-blue-700 dark:text-blue-300" };
  if (item.state === "draft_pending") return { label: "AI 起草中", className: "bg-purple-500/15 text-purple-700 dark:text-purple-300" };
  if (item.state === "stopped") return { label: "已中止", className: "bg-muted text-muted-foreground" };
  if (item.state === "done") {
    if (item.manualTransfer) return { label: "已转人工", className: "bg-secondary text-secondary-foreground" };
    if (item.delivery?.decision === "accept") return { label: "已签收", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" };
    if (item.delivery?.decision === "return") return { label: "已退回", className: "bg-destructive/15 text-destructive" };
    return { label: "待验收", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" };
  }
  return { label: item.state, className: "bg-muted text-muted-foreground" };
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
      <ol>
        {plan.steps.map((step, index) => {
          if (reviewOnly && !step.review) return null;
          const prev = plan.steps[index - 1];
          const mode = modes[step.mode];
          return (
            <li key={step.code} className="border-b">
              {!reviewOnly && prev && prev.agentId !== step.agentId && (
                <div className="flex items-center gap-2 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  交接 · {prev.roleName}<ArrowRight className="size-3" aria-hidden />{step.roleName}
                </div>
              )}
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-3 rounded-sm px-2 py-3 hover:bg-accent focus-visible:outline-ring">
                  <span className="text-xs tabular-nums text-muted-foreground">{String(index + 1).padStart(2, "0")}</span>
                  <AgentAvatar agent={{ id: step.agentId, name: step.roleName }} size={32} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{step.name}</div>
                    <div className="mt-1 text-xs text-muted-foreground">{step.roleName} · {step.code}</div>
                  </div>
                  <span className={step.review ? "flex items-center gap-1.5 rounded-md bg-secondary px-2 py-1 text-xs text-secondary-foreground" :
                    "flex items-center gap-1.5 text-xs text-muted-foreground"}>
                    <mode.icon className="size-3.5" />{mode.name}{step.review && step.mode !== "gate" ? " + 核验" : ""}
                  </span>
                  <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" aria-hidden />
                </summary>
                <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 px-4 pb-4 text-sm leading-relaxed">
                  {[["所需资料", step.input], ["交付物", step.output], ["验收条件", step.check], ["岗位技能", step.skill]].map(([k, v]) =>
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
    <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <header className="flex items-center justify-between gap-4 border-b pb-5">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold"><Workflow className="size-5" />业务流程</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {plans.length ? `${plans.length} 条标准流程 · ${allSteps.length} 个步骤 · ${seats} 个岗位` : "管理组织的标准流程与岗位交接"}
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={query.isFetching || save.isPending}
          onClick={() => { save.reset(); void query.refetch(); }}><RefreshCw />刷新</Button>
      </header>
      {query.isPending && <p role="status" className="flex gap-2 py-6 text-sm"><Loader2 className="size-4 animate-spin" />正在读取组织流程</p>}
      {query.isRefetchError && query.data?.companyId === companyId && (
        <p role="status" className="py-4 text-sm text-muted-foreground">刷新失败，当前显示上次读取的流程。请刷新后再修改策略。</p>
      )}
      {query.isLoadingError && <p role="alert" className="py-4 text-sm text-destructive">无法读取流程。请确认当前公司已连接智脉服务并刷新。</p>}
      {!plan && query.isSuccess && <p className="py-6 text-sm text-muted-foreground">当前组织还没有发布业务流程。</p>}
      {plan && <div className="grid items-start gap-6 pt-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <nav aria-label="已发布的业务流程" className="grid gap-1 sm:grid-cols-2 lg:sticky lg:top-4 lg:grid-cols-1">
          {plans.map(p => (
            <button key={p.id} aria-pressed={plan.id === p.id} disabled={save.isPending}
              onClick={() => { setSearch({ scene: p.scene }, { replace: true }); save.reset(); }}
              className="rounded-lg px-3 py-3 text-left hover:bg-accent aria-pressed:bg-accent aria-pressed:text-accent-foreground">
              <span className="block text-sm font-medium">{p.name}</span>
              <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                {p.enabled && !p.blocked.length ? <CircleCheck className="size-3" /> : <Pause className="size-3" />}
                {status(p)} · {p.steps.length} 步 · {new Set(p.steps.map(s => s.agentId)).size} 个岗位
              </span>
            </button>
          ))}
        </nav>
        <article className="min-w-0 lg:border-l lg:pl-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{plan.name}</h2>
            <span className="text-xs text-muted-foreground">技能版本 {plan.version.slice(0, 8)} · 策略 v{plan.rev}</span>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{plan.detail}</p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button size="sm" variant={plan.enabled ? "outline" : "default"} disabled={busy}
              onClick={() => save.mutate({ plan, change: "enabled" })}>
              {plan.enabled ? <><Pause />暂停派单</> : <><Play />恢复派单</>}
            </Button>
            <Button variant={plan.requireSource ? "secondary" : "outline"} size="sm" aria-pressed={plan.requireSource}
              disabled={busy} onClick={() => save.mutate({ plan, change: "requireSource" })}>
              <FileText />必须引用公司资料 · {plan.requireSource ? "开" : "关"}
            </Button>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            策略在新建与下一次派单前生效。已派发的步骤可继续完成，人工核验仍需审批。
          </p>
          {plan.blocked.length > 0 && <p role="status" className="mt-2 text-sm">岗位暂不可用 · {plan.blocked.join("、")}</p>}
          {save.error && <p role="alert" className="mt-2 text-sm text-destructive">策略未保存。请核对最新版本后重试。</p>}
          {save.isSuccess && <p role="status" className="mt-2 text-xs text-muted-foreground">已更新组织策略并记录操作</p>}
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
  readOnly,
  onMutated,
}: {
  companyId: string;
  caseId: string;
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
      setDecision("approve");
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
    return <p className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取案卷详情…</p>;
  }
  if (!detail || !item || isAccessDenied(detailQuery.error) ||
    (detailQuery.error instanceof ApiError && detailQuery.error.status === 404)) {
    return <p className="py-3 text-sm text-destructive">读取案卷详情失败：{formatPluginOrgError(detailQuery.error)}</p>;
  }

  const badge = caseStateBadge(item);
  const actionsDisabled = readOnly || detailQuery.isRefetchError || runAction.isPending;
  const stepOptions = currentStep?.options?.length ? currentStep.options : ["approve", "reject"];
  const isActive = item.state === "need" || item.state === "review" || item.state === "draft_pending";

  return (
    <motion.div
      key={item.id}
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_OUT_SMOOTH }}
      className="space-y-4 rounded-xl border bg-card p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold">{item.name}</h3>
            <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${badge.className}`}>{badge.label}</span>
            <span className="text-xs text-muted-foreground">rev {item.rev} · {item.scene}</span>
          </div>
          {item.message && <p className="mt-1.5 text-sm text-muted-foreground">{item.message}</p>}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={detailQuery.isFetching} onClick={() => void detailQuery.refetch()}>
            <RefreshCw className="size-3.5" />刷新详情
          </Button>
          {isActive && (
            !confirmStop ? (
              <Button size="sm" variant="outline" disabled={actionsDisabled} onClick={() => setConfirmStop(true)}>
                <StopCircle className="size-3.5" />中止案卷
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
        <p role="status" className="text-sm text-muted-foreground">详情刷新失败，当前显示上次读取的案卷。请刷新详情后再操作。</p>
      )}
      {currentStep && (
        <div className="flex items-center gap-3.5 rounded-lg border bg-muted/35 p-3.5 text-sm">
          <RoleIpAvatar
            roleKey={currentStep.role}
            name={currentStep.roleName}
            size={48}
            working={item.state === "draft_pending"}
            waiting={item.state === "review" || item.state === "need"}
            still={reduced}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                当前步骤：{currentStep.code} · {currentStep.name}
              </span>
              <span className="text-xs text-muted-foreground">
                责任岗位：{currentStep.roleName}（{currentStep.role}） · {modes[currentStep.mode]?.name ?? currentStep.mode}
              </span>
            </div>
            {currentStep.output && <p className="mt-1 text-xs text-muted-foreground">预期交付：{currentStep.output}</p>}
            {currentStep.check && <p className="mt-0.5 text-xs text-muted-foreground">核验标准：{currentStep.check}</p>}
          </div>
        </div>
      )}

      {notice && (
        <p role="status" className={notice.kind === "err" ? "text-sm text-destructive" : "text-sm text-emerald-700 dark:text-emerald-300"}>
          {notice.text}
        </p>
      )}

      {item.state === "need" && (
        <div className="space-y-2 rounded-md border p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">补充结构化资料（每行填写 字段=值）</span>
            {item.materialKeys.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setShowCorrect((v) => !v)}>
                {showCorrect ? "隐藏已录入字段" : `查看/更正已录入字段 (${item.materialKeys.length})`}
              </Button>
            )}
          </div>
          {showCorrect && item.materialKeys.length > 0 && (
            <p className="text-xs text-muted-foreground">
              已录入字段键（可重新填写同名字段覆盖）：{item.materialKeys.join("、")}
            </p>
          )}
          {currentStep && currentStep.requiredFields.length > 0 && (
            <p className="text-xs text-muted-foreground">当前步骤必填：{currentStep.requiredFields.join("、")}</p>
          )}
          <textarea
            className="w-full rounded-md border bg-background p-2 text-sm"
            rows={3}
            placeholder={"例如：\n订单编号=ORD-2026001\n问题类型=破损补发"}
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
                setNotice({ kind: "ok", text: "资料已提交，流程已推进。" });
              })
            }
          >
            提交补充资料
          </Button>
        </div>
      )}

      {item.state === "review" && (
        <div className="space-y-2 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium">人工核验门禁</span>
            <Button
              size="sm"
              variant="outline"
              disabled={actionsDisabled}
              onClick={() =>
                runAction.mutate(async () => {
                  const res = await reorchestratePluginFlow(companyId, item.id);
                  setNotice({ kind: "ok", text: res.orchestrated ? "已重新下发 Paperclip 确认卡。" : "当前状态无需重发。" });
                })
              }
            >
              <RotateCcw className="size-3.5" />重新下发确认卡
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {stepOptions.map((opt) => (
              <Button
                key={opt}
                size="sm"
                variant={decision === opt ? "default" : "outline"}
                onClick={() => setDecision(opt)}
              >
                {opt}
              </Button>
            ))}
          </div>
          <textarea
            className="w-full rounded-md border bg-background p-2 text-sm"
            rows={2}
            placeholder="请填写至少 5 个字的核验依据（禁止填写明文账号/金额/密钥）"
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
                setNotice({ kind: "ok", text: `已提交核验结论：${decision}` });
              })
            }
          >
            提交核验结论
          </Button>
        </div>
      )}

      {item.state === "draft_pending" && (
        <div className="space-y-2 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium">等待岗位 AI 起草（支持重新唤醒或人工接管）</span>
            <Button
              size="sm"
              variant="outline"
              disabled={actionsDisabled}
              onClick={() =>
                runAction.mutate(async () => {
                  const res = await reorchestratePluginFlow(companyId, item.id);
                  setNotice({ kind: "ok", text: res.orchestrated ? "已重新唤醒对应岗位 AI 执行草稿步骤。" : "当前无需重新唤醒。" });
                })
              }
            >
              <RotateCcw className="size-3.5" />重新唤醒岗位 AI
            </Button>
          </div>
          <textarea
            className="w-full rounded-md border bg-background p-2 text-sm"
            rows={3}
            placeholder="如需人工接管，在此输入脱敏草稿内容提交…"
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
                setNotice({ kind: "ok", text: "草稿已提交并推进至下一步。" });
              })
            }
          >
            人工提交草稿
          </Button>
        </div>
      )}

      {item.state === "done" && !item.delivery && !item.manualTransfer && (
        <div className="space-y-2 rounded-md border p-3">
          <span className="text-sm font-medium">最终交付验收（签收后自动沉淀为组织决策记忆）</span>
          <div className="flex gap-2">
            <Button size="sm" variant={deliveryDecision === "accept" ? "default" : "outline"} onClick={() => setDeliveryDecision("accept")}>
              <CheckCircle2 className="size-3.5" />验收签收
            </Button>
            <Button size="sm" variant={deliveryDecision === "return" ? "destructive" : "outline"} onClick={() => setDeliveryDecision("return")}>
              退回整改
            </Button>
          </div>
          <textarea
            className="w-full rounded-md border bg-background p-2 text-sm"
            rows={2}
            placeholder="请填写至少 5 个字的验收结论或退回意见…"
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
                setNotice({ kind: "ok", text: deliveryDecision === "accept" ? "已签收并沉淀组织记忆。" : "已退回案卷。" });
              })
            }
          >
            提交验收结论
          </Button>
        </div>
      )}

      {detail.latestHandoff && (
        <div className="rounded-md bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          最近交接契约：{detail.latestHandoff.fromStep} → {detail.latestHandoff.toStep ?? "完成"} · 摘要 hash{" "}
          <code>{detail.latestHandoff.deliverableHash.slice(0, 12)}</code> · {detail.latestHandoff.sanitizedSummary}
        </div>
      )}

      {detail.steps.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-medium text-muted-foreground">执行轨迹（{detail.steps.length} 条）</h4>
          <ol className="space-y-1.5 text-xs">
            {detail.steps.map((s, idx) => (
              <motion.li
                key={`${s.stepCode}-${idx}`}
                initial={reduced ? false : { opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.18, delay: reduced ? 0 : Math.min(idx * 0.025, 0.18), ease: EASE_OUT_SMOOTH }}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background/60 px-3 py-2 transition-[border-color,background-color] duration-150 hover:border-foreground/20"
              >
                <span className="flex items-center gap-2">
                  <RoleIpAvatar roleKey={s.roleKey} size={24} still />
                  <strong className="tabular-nums">{s.stepCode}</strong>
                  <span className="text-muted-foreground">[{s.roleKey}/{s.kind}]</span>
                  <span>{s.sanitizedSummary}</span>
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {new Date(s.createdAt).toLocaleString("zh-CN")}
                </span>
              </motion.li>
            ))}
          </ol>
        </div>
      )}
    </motion.div>
  );
}

function PluginOrgConsole({ companyId, flowsQuery }: {
  companyId: string;
  flowsQuery: UseQueryResult<PluginFlowsData>;
}) {
  const client = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const initialScene = search.get("scene") ?? "";
  const [tab, setTab] = useState<"cases" | "definitions" | "governance" | "memories">(
    initialScene ? "definitions" : "cases",
  );
  const [stateFilter, setStateFilter] = useState<string>("all");
  const [sceneFilter, setSceneFilter] = useState<string>(initialScene);
  const [selectedCaseId, setSelectedCaseId] = useState<string>("");
  const [showStartForm, setShowStartForm] = useState(false);
  const [startScene, setStartScene] = useState(initialScene);
  const [startSourceId, setStartSourceId] = useState("");
  const [startRefs, setStartRefs] = useState({ customer: "", order: "", product: "", session: "" });
  const [startInput, setStartInput] = useState("");
  const [roleUserId, setRoleUserId] = useState("");
  const [roleKeyInput, setRoleKeyInput] = useState("");
  const [handoverAgent, setHandoverAgent] = useState<Record<string, string>>({});
  const [memQuery, setMemQuery] = useState("");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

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
  const agentsQuery = useQuery({
    queryKey: ["company-agents", companyId],
    queryFn: () => api.get<Agent[]>(`/companies/${companyId}/agents`),
    enabled: tab === "governance",
  });

  const definitions = flowsQuery.data?.definitions ?? [];
  const cases = flowsQuery.data?.cases ?? [];
  const governance = isAccessDenied(govQuery.error) ? undefined : govQuery.data;
  const governanceDisabled = readOnly || !governance || govQuery.isRefetchError;

  const filteredCases = useMemo(() => {
    return cases.filter((c) => {
      if (stateFilter !== "all" && c.state !== stateFilter) return false;
      if (sceneFilter && c.scene !== sceneFilter) return false;
      return true;
    });
  }, [cases, stateFilter, sceneFilter]);

  useEffect(() => {
    if (!startScene && definitions.length > 0) {
      const enabledDef = definitions.find((d) => d.enabled) ?? definitions[0];
      if (enabledDef) setStartScene(enabledDef.scene);
    }
  }, [definitions, startScene]);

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
    onSuccess: () => {
      setBanner({ kind: "ok", text: "流程策略已更新，并在云端与桌面端即时生效。" });
      invalidateAll();
    },
    onError: (err) => setBanner({ kind: "err", text: formatPluginOrgError(err) }),
  });

  const startMutation = useMutation({
    mutationFn: () =>
      startPluginFlow(companyId, {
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

  const activeCase = filteredCases.find((c) => c.id === selectedCaseId) ?? filteredCases[0];
  const reduced = useReducedMotion() === true;

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Workflow className="size-5" />
            智脉业务流程与组织治理
          </h1>
          <p className="mt-1 text-sm tabular-nums text-muted-foreground">
            {definitions.length} 条流程定义 · {cases.length} 份案卷 · {governance?.identities.length ?? 0} 个 AI 岗位 · {governance?.feishuSources.length ?? 0} 个飞书知识源（与桌面端实时同步）
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={readOnly} onClick={() => { setTab("cases"); setShowStartForm((v) => !v); }}>
            <Plus className="size-4" />发起新流程
          </Button>
          <Button variant="outline" size="sm" disabled={flowsQuery.isFetching} onClick={invalidateAll}>
            <RefreshCw className={`size-3.5 ${flowsQuery.isFetching && !reduced ? "animate-spin" : ""}`} />刷新
          </Button>
        </div>
      </header>

      {readOnly && (
        <p role="status" className="mt-3 text-sm text-muted-foreground">流程刷新失败，当前显示上次读取的案卷。请刷新后再操作。</p>
      )}
      <nav className="mt-4 flex flex-wrap items-center justify-between gap-3 border-b pb-3" aria-label="业务流程视图切换">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border bg-muted/40 p-1">
          {([
            ["cases", `在途案卷 (${cases.length})`, Workflow],
            ["definitions", `流程定义与策略 (${definitions.length})`, GitPullRequest],
            ["governance", `组织治理与飞书源 (${governance?.identities.length ?? 0})`, Users],
            ["memories", "组织决策记忆", BookOpen],
          ] as const).map(([key, label, Icon]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setTab(key)}
                className={`relative z-10 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150 ${active ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {active && (
                  <motion.span
                    layoutId="web-flows-tab-pill"
                    transition={reduced ? { duration: 0 } : SPRING_TAB}
                    className="absolute inset-0 -z-10 rounded-md bg-background shadow-xs ring-1 ring-border/70"
                  />
                )}
                <Icon className="size-3.5" />
                {label}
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
          className={`mt-3 rounded-lg border px-3.5 py-2 text-sm ${banner.kind === "err" ? "border-destructive/40 text-destructive" : "border-emerald-500/30 text-emerald-700 dark:text-emerald-300"}`}
        >
          {banner.text}
        </motion.p>
      )}

      <AnimatePresence initial={false}>
      {showStartForm && (
        <motion.section
          initial={reduced ? false : { opacity: 0, y: -8, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduced ? undefined : { opacity: 0, y: -6, scale: 0.99 }}
          transition={{ duration: 0.22, ease: EASE_OUT_SMOOTH }}
          className="mt-4 space-y-3 rounded-xl border bg-muted/20 p-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">发起新业务流程案卷</h2>
            <Button size="sm" variant="ghost" onClick={() => setShowStartForm(false)}>收起</Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">选择流程场景</span>
              <select
                className="w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
                value={startScene}
                onChange={(e) => setStartScene(e.target.value)}
              >
                {definitions.filter((d) => d.enabled).map((d) => (
                  <option key={d.id} value={d.scene}>
                    {d.name}（{d.scene} · {d.stepCount} 步）
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">关联飞书资料源（可选）</span>
              <select
                className="w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
                value={startSourceId}
                onChange={(e) => setStartSourceId(e.target.value)}
              >
                <option value="">不指定飞书资料源</option>
                {(governance?.feishuSources ?? []).map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.title || src.sourceKey}（rev {src.rev}）
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-4">
            {([
              ["customer", "客户编号"],
              ["order", "订单编号"],
              ["product", "商品编号"],
              ["session", "场次编号"],
            ] as const).map(([key, label]) => (
              <input
                key={key}
                className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
                placeholder={`${label}（可选）`}
                value={startRefs[key]}
                onChange={(e) => setStartRefs((prev) => ({ ...prev, [key]: e.target.value }))}
              />
            ))}
          </div>
          <textarea
            className="w-full rounded-md border bg-background p-2 text-sm"
            rows={3}
            placeholder={"可选初始结构化字段（每行填写 字段=值）：\n渠道=抖音\n需求摘要=达人试播排期"}
            value={startInput}
            onChange={(e) => setStartInput(e.target.value)}
          />
          <Button size="sm" disabled={readOnly || startMutation.isPending || !startScene} onClick={() => startMutation.mutate()}>
            {startMutation.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            确认发起
          </Button>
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
          className="mt-5 space-y-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border bg-muted/35 p-0.5">
              {(["all", "need", "review", "draft_pending", "done", "stopped"] as const).map((st) => {
                const active = stateFilter === st;
                return (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStateFilter(st)}
                    className={`relative z-10 rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 ${active ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    {active && (
                      <motion.span
                        layoutId="web-flows-state-pill"
                        transition={reduced ? { duration: 0 } : SPRING_TAB}
                        className="absolute inset-0 -z-10 rounded-md bg-background shadow-xs ring-1 ring-border/70"
                      />
                    )}
                    {st === "all" ? "全部" : st === "need" ? "待补资料" : st === "review" ? "待核验" : st === "draft_pending" ? "AI 起草中" : st === "done" ? "已完成" : "已中止"}
                  </button>
                );
              })}
            </div>
            <select
              aria-label="按流程筛选"
              className="rounded-md border bg-background px-2.5 py-1.5 text-xs"
              value={sceneFilter}
              onChange={(e) => {
                setSceneFilter(e.target.value);
                if (e.target.value) setSearch({ scene: e.target.value }, { replace: true });
                else setSearch({}, { replace: true });
              }}
            >
              <option value="">全部流程</option>
              {definitions.map((d) => (
                <option key={d.id} value={d.scene}>{d.name}</option>
              ))}
            </select>
          </div>

          {filteredCases.length === 0 ? (
            <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              当前筛选条件下暂无在途案卷，点击右上角「发起新流程」即可启动。
            </p>
          ) : (
            <div className="grid items-start gap-5 lg:grid-cols-[20rem_minmax(0,1fr)]">
              <div className="space-y-2">
                {filteredCases.map((item, idx) => {
                  const badge = caseStateBadge(item);
                  const active = activeCase?.id === item.id;
                  return (
                    <motion.button
                      key={item.id}
                      type="button"
                      initial={reduced ? false : { opacity: 0, y: 5 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.18, delay: reduced ? 0 : Math.min(idx * 0.025, 0.16), ease: EASE_OUT_SMOOTH }}
                      onClick={() => setSelectedCaseId(item.id)}
                      className={`w-full rounded-xl border p-3.5 text-left transition-[transform,border-color,background-color,box-shadow] duration-150 hover:-translate-y-0.5 hover:bg-accent/50 hover:shadow-xs active:scale-[0.99] ${active ? "border-primary bg-accent/60 shadow-xs" : ""}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">{item.name}</span>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${badge.className}`}>{badge.label}</span>
                      </div>
                      <div className="mt-1 text-xs tabular-nums text-muted-foreground">
                        {item.scene} · v{item.rev} · {new Date(item.updatedAt).toLocaleString("zh-CN")}
                      </div>
                      {item.message && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.message}</p>}
                    </motion.button>
                  );
                })}
              </div>
              <div className="min-w-0">
                {activeCase && (
                  <CaseDetailPanel
                    key={activeCase.id}
                    companyId={companyId}
                    caseId={activeCase.id}
                    readOnly={readOnly}
                    onMutated={invalidateAll}
                  />
                )}
              </div>
            </div>
          )}
        </motion.section>
      )}

      {tab === "definitions" && (
        <motion.section
          key="tab-definitions"
          initial={reduced ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? undefined : { opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: EASE_OUT_SMOOTH }}
          className="mt-5 space-y-3"
        >
          {definitions.length === 0 ? (
            <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              当前组织尚未安装业务流程定义。可使用部署脚本 <code>migrate-legacy-haohu.mjs</code> 或 MCP 工具 <code>zhimai_flow_install</code> 安装。
            </p>
          ) : (
            definitions.map((def) => (
              <article key={def.id} className="rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-semibold">{def.name}</h2>
                      <span className="rounded bg-muted px-2 py-0.5 text-xs">{def.scene}</span>
                      <span className="text-xs text-muted-foreground">
                        版本 {def.version.slice(0, 12)} · {def.stepCount} 步 · 策略 v{def.rev}
                      </span>
                    </div>
                    {def.detail && <p className="mt-1 text-sm text-muted-foreground">{def.detail}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant={def.enabled ? "outline" : "default"}
                      disabled={readOnly || toggleMutation.isPending}
                      onClick={() => toggleMutation.mutate({ def, field: "enabled" })}
                    >
                      {def.enabled ? <><Pause className="size-3.5" />暂停派单</> : <><Play className="size-3.5" />恢复派单</>}
                    </Button>
                    <Button
                      size="sm"
                      variant={def.requireSource ? "secondary" : "outline"}
                      disabled={readOnly || toggleMutation.isPending}
                      onClick={() => toggleMutation.mutate({ def, field: "requireSource" })}
                    >
                      <FileText className="size-3.5" />必须引用资料 · {def.requireSource ? "开" : "关"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={readOnly || !def.enabled}
                      onClick={() => {
                        setStartScene(def.scene);
                        setShowStartForm(true);
                        setTab("cases");
                      }}
                    >
                      发起此流程 <ArrowRight className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </article>
            ))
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
          className="mt-5 space-y-6"
        >
          <div className="rounded-xl border p-4">
            <h2 className="text-sm font-semibold">公司 AI 岗位资产（{governance?.identities.length ?? 0}）</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              岗位身份与 IP 形象归属公司并在桌面端与服务端保持完全一致；支持暂停、解绑或平滑交接至新 Agent。
            </p>
            <div className="mt-3 space-y-2">
              {(governance?.identities ?? []).map((id) => (
                <div key={id.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-sm transition-[border-color,background-color] duration-150 hover:border-foreground/20 hover:bg-muted/20">
                  <div className="flex items-center gap-3">
                    <RoleIpAvatar
                      roleKey={id.roleKey}
                      name={id.displayName}
                      size={40}
                      still={reduced || id.status !== "active" || !id.agentId}
                      muted={id.status === "paused" || !id.agentId}
                    />
                    <div>
                      <span className="font-medium">{id.displayName}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        岗位标识：{id.roleKey} · 状态：{id.status === "active" ? "在岗" : id.status === "paused" ? "已暂停" : id.status} · 智能体：{id.agentId ?? "未绑定"}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={governanceDisabled || govActionMutation.isPending}
                      onClick={() =>
                        govActionMutation.mutate(async () => {
                          await managePluginIdentity(companyId, {
                            roleKey: id.roleKey,
                            action: id.status === "paused" ? "resume" : "pause",
                          });
                          return `岗位 ${id.roleKey} 已${id.status === "paused" ? "恢复" : "暂停"}。`;
                        })
                      }
                    >
                      {id.status === "paused" ? "恢复" : "暂停"}
                    </Button>
                    {id.agentId && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={governanceDisabled || govActionMutation.isPending}
                        onClick={() =>
                          govActionMutation.mutate(async () => {
                            await managePluginIdentity(companyId, { roleKey: id.roleKey, action: "unbind" });
                            return `岗位 ${id.roleKey} 已解绑 Agent。`;
                          })
                        }
                      >
                        解绑
                      </Button>
                    )}
                    <select
                      aria-label={`选择 ${id.roleKey} 交接目标 Agent`}
                      className="rounded border bg-background px-2 py-1 text-xs"
                      value={handoverAgent[id.roleKey] ?? ""}
                      onChange={(e) => setHandoverAgent((prev) => ({ ...prev, [id.roleKey]: e.target.value }))}
                    >
                      <option value="">交接至 AI 同事…</option>
                      {(agentsQuery.data ?? [])
                        .filter((a) => a.status !== "terminated" && a.id !== id.agentId)
                        .map((a) => (
                          <option key={a.id} value={a.id}>{a.name} ({a.role})</option>
                        ))}
                    </select>
                    <Button
                      size="sm"
                      disabled={governanceDisabled || govActionMutation.isPending || !handoverAgent[id.roleKey]}
                      onClick={() =>
                        govActionMutation.mutate(async () => {
                          await managePluginIdentity(companyId, {
                            roleKey: id.roleKey,
                            action: "handover",
                            toAgentId: handoverAgent[id.roleKey],
                          });
                          return `岗位 ${id.roleKey} 已交接至新 Agent，在途案卷已自动转移。`;
                        })
                      }
                    >
                      执行交接
                    </Button>
                  </div>
                </div>
              ))}
              {(governance?.identities.length ?? 0) === 0 && (
                <p className="text-xs text-muted-foreground">尚未注册 AI 岗位身份。</p>
              )}
            </div>
          </div>

          <div className="rounded-lg border p-4">
            <h2 className="text-sm font-semibold">人类成员业务岗位授权（RBAC）</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              授予成员对应岗位后，成员即可在桌面端与 Web 端审批/操作归属该岗位的流程节点，无需管理员权限。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <input
                className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
                placeholder="成员 userId"
                value={roleUserId}
                onChange={(e) => setRoleUserId(e.target.value)}
              />
              <input
                className="min-w-[14rem] rounded-md border bg-background px-2.5 py-1.5 text-sm"
                placeholder="岗位标识（如 finance / ops / lead）"
                value={roleKeyInput}
                onChange={(e) => setRoleKeyInput(e.target.value)}
              />
              <Button
                size="sm"
                disabled={governanceDisabled || govActionMutation.isPending || !roleUserId.trim() || !roleKeyInput.trim()}
                onClick={() =>
                  govActionMutation.mutate(async () => {
                    await setPluginMemberRole(companyId, {
                      userId: roleUserId.trim(),
                      roleKey: roleKeyInput.trim(),
                      action: "grant",
                    });
                    setRoleUserId("");
                    setRoleKeyInput("");
                    return "已授予成员业务岗位权限。";
                  })
                }
              >
                授予角色
              </Button>
            </div>
            <div className="mt-3 space-y-1.5">
              {(governance?.memberRoles ?? []).filter((r) => r.status === "active").map((r) => (
                <div key={`${r.userId}-${r.roleKey}`} className="flex items-center justify-between rounded border px-3 py-1.5 text-xs">
                  <span>
                    <strong>{r.userId}</strong> → <code>{r.roleKey}</code>（授权人：{r.grantedBy}）
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={governanceDisabled || govActionMutation.isPending}
                    onClick={() =>
                      govActionMutation.mutate(async () => {
                        await setPluginMemberRole(companyId, {
                          userId: r.userId,
                          roleKey: r.roleKey,
                          action: "revoke",
                        });
                        return `已撤销 ${r.userId} 的 ${r.roleKey} 权限。`;
                      })
                    }
                  >
                    撤销
                  </Button>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">飞书受控知识源（{governance?.feishuSources.length ?? 0}）</h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  仅展示元数据与岗位授权矩阵；资料正文受租约、撤权联动与脱敏门禁保护。
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={governanceDisabled || govActionMutation.isPending}
                onClick={() =>
                  govActionMutation.mutate(async () => {
                    const res = await syncPluginFeishuDue(companyId);
                    return `飞书到期源同步完成，本次同步 ${res.syncedCount} 个知识源。`;
                  })
                }
              >
                <RefreshCw className="size-3.5" />立即同步到期源
              </Button>
            </div>
            <div className="mt-3 space-y-2">
              {(governance?.feishuSources ?? []).map((src) => {
                const expired = src.leaseUntilMs > 0 && src.leaseUntilMs < Date.now();
                return (
                  <div key={src.id} className="rounded border px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-sm">{src.title || src.sourceKey}</span>
                      <span className={expired ? "text-destructive" : "text-muted-foreground"}>
                        {src.sourceType} · rev {src.rev} · {expired ? "租约已过期" : "租约有效"}
                        {src.reviewRequired ? " · 变更待复核" : ""}
                      </span>
                    </div>
                    <div className="mt-1 text-muted-foreground">
                      授权岗位：{src.grants.length ? src.grants.join("、") : "仅管理员"} · 同步至 LLM Wiki：{src.syncToWiki ? "是" : "否"}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border p-4">
            <h2 className="text-sm font-semibold">治理管理员（{governance?.admins.length ?? 0}）</h2>
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              {(governance?.admins ?? []).map((a) => (
                <span key={a.userId} className="rounded-md border px-2.5 py-1">
                  {a.userId} · {a.status === "active" ? "有效管理员" : `已交接给 ${a.handedOverTo ?? "继任者"}`}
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
          className="mt-5 space-y-3"
        >
          <div className="flex items-center gap-2">
            <input
              className="w-full max-w-md rounded-md border bg-background px-3 py-1.5 text-sm"
              placeholder="搜索已沉淀的组织决策结论或理由…"
              value={memQuery}
              onChange={(e) => setMemQuery(e.target.value)}
            />
            <Button size="sm" variant="outline" onClick={() => void memQueryRes.refetch()}>
              <RefreshCw className="size-3.5" />刷新
            </Button>
          </div>
          {memQueryRes.isPending && <p className="text-sm text-muted-foreground">正在加载组织决策记忆…</p>}
          {(memQueryRes.data ?? []).map((m, idx) => (
            <motion.article
              key={m.id}
              initial={reduced ? false : { opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18, delay: reduced ? 0 : Math.min(idx * 0.025, 0.16), ease: EASE_OUT_SMOOTH }}
              className="flex items-start gap-3 rounded-xl border p-3.5 text-sm transition-[border-color,box-shadow] duration-150 hover:border-foreground/20 hover:shadow-xs"
            >
              <RoleIpAvatar roleKey={m.roleKey} size={34} still />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>场景：{m.scene} · 岗位：{m.roleKey}</span>
                  <span className="tabular-nums">{new Date(m.createdAt).toLocaleString("zh-CN")}</span>
                </div>
                <p className="mt-1 font-medium">{m.summary}</p>
                {m.rationale && <p className="mt-1 text-xs text-muted-foreground">决策依据：{m.rationale}</p>}
              </div>
            </motion.article>
          ))}
          {memQueryRes.isSuccess && (memQueryRes.data?.length ?? 0) === 0 && (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              暂无匹配的组织决策记忆。业务案卷签收后会自动沉淀于此。
            </p>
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
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />正在读取智脉业务流程…
        </p>
      </main>
    );
  }
  if (isAccessDenied(probe.error)) {
    return (
      <main className="mx-auto max-w-6xl space-y-3 px-4 py-6">
        <p role="alert">当前账号无法读取该组织的业务流程。请确认登录状态和访问权限。</p>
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
  if (!selectedCompanyId) return <p className="p-6 text-sm">请选择组织</p>;
  return <UnifiedBusinessFlows key={selectedCompanyId} companyId={selectedCompanyId} />;
}
