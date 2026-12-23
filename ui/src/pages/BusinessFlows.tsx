import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight, Calculator, ChevronDown, CircleCheck, FilePenLine, FileText, GitPullRequest,
  Loader2, Pause, Play, RefreshCw, ShieldCheck, Workflow,
} from "lucide-react";
import { api } from "../api/client";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { Button } from "../components/ui/button";

import { useSearchParams } from "react-router-dom";
import { ProcedureActivity } from "../components/ZhimaiCrewBoard";
import { AgentAvatar } from "../components/AgentAvatar";
import type { BusinessPlan as Plan, Registry } from "../lib/zhimai-work";

const modes = {
  draft: { icon: FilePenLine, name: "AI 起草" },
  compute: { icon: Calculator, name: "规则核算" },
  gate: { icon: ShieldCheck, name: "人工核验" },
};
const status = (plan: Plan) => !plan.enabled ? "已暂停" : plan.blocked.length ? "待绑定" : "已启用";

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
                  {[["所需资料", step.input], ["交付物", step.output], ["验收条件", step.check], ["岗位技能", step.skill]].map(([k,v]) =>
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

export function BusinessFlows() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => { setBreadcrumbs([{ label: "业务流程" }]); }, [setBreadcrumbs]);
  if (!selectedCompanyId) return <p className="p-6 text-sm">请选择组织</p>;
  return <RegistryPage key={selectedCompanyId} companyId={selectedCompanyId} />;
}
