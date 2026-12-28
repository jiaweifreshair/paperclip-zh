import { uiText, currentLanguage } from "@/i18n/workbench";
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Calculator, RotateCw } from "lucide-react";
import {
  collaborationExecutionSchema,
  collaborationToolNames,
  type CollaborationExecution,
  type CollaborationCatalog,
} from "@paperclipai/shared/collaboration-execution";
import type { AgentConfigurationResponse } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { queryKeys } from "@/lib/queryKeys";

type Run = {
  id: string;
  runId: string;
  phase: string;
  at: string;
  round: string;
  runner: string;
  receipt?: {
    version: string;
    toolName: string;
    model?: string;
    durationMs: number;
    inputTokens?: number;
    outputTokens?: number;
  };
};
type Props = { companyId: string; agentId: string };
const phases: Record<string, string> = {
  queued: "待执行",
  review: "待复核",
  decision: "待验收",
  accepted: "已验收",
  closed: "自动交付",
};
const numericValue = (value: number | undefined, fallback: number) =>
  Number.isNaN(value) ? "" : (value ?? fallback);
const field = "flex min-w-0 flex-col gap-2 text-sm font-medium";
const row = "grid gap-4 sm:grid-cols-2";

function useExecution({ companyId, agentId }: Props) {
  return useQuery({
    queryKey: ["collaboration-execution", companyId, agentId],
    queryFn: () =>
      api.get<CollaborationCatalog & { runs: Run[] }>(
        `/companies/${companyId}/collaboration/agents/${agentId}`,
      ),
    refetchOnMount: "always",
  });
}

export function CollaborationRuns(props: Props) {
  const { data, isError, refetch, isFetching } = useExecution(props);
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">协同任务执行记录</h3>
        <Button size="sm" variant="ghost" disabled={isFetching} onClick={() => void refetch()}>
          <RotateCw />
          刷新记录
        </Button>
      </div>
      {isError ? (
        <p role="alert">未能读取协同记录，请刷新。</p>
      ) : !data?.runs.length ? (
        <p className="text-sm text-muted-foreground">
          {data ? "还没有来自协同任务的交付记录。" : "载入记录中…"}
        </p>
      ) : (
        <div className="divide-y">
          {data.runs.map(({ id, runId, round, phase, at, receipt: r, runner }) => (
            <div
              className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
              key={runId}
            >
              <div className="space-y-1">
                <div>
                  <span className="font-mono">#{id.slice(0, 8).toUpperCase()}</span> ·{" "}
                  {currentLanguage() === "en" ? `Round ${round}` : `第 ${round} 轮`} ·{" "}
                  {uiText(phases[phase] ?? phase)}
                </div>
                <div className="text-xs text-muted-foreground">
                  {new Date(at).toLocaleString(document.documentElement.lang)} ·{" "}
                  {r
                    ? [uiText(r.toolName), r.model].filter(Boolean).join(" · ")
                    : runner === "statistics"
                      ? "本机计算"
                      : "模型推理"}
                </div>
              </div>
              {r && (
                <div className="text-right text-xs text-muted-foreground">
                  <div>
                    配置 <span className="font-mono">{r.version}</span>
                  </div>
                  <div>
                    {r.inputTokens != null
                      ? `${uiText("输入")} ${r.inputTokens} · ${uiText("输出")} ${r.outputTokens} ${uiText("词元")} · `
                      : ""}
                    {r.durationMs} {uiText("毫秒")}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function AgentExecutionPanel(props: Props) {
  const { companyId, agentId } = props;
  const catalog = useExecution(props);
  const current = useQuery({
    queryKey: ["agent-execution-config", companyId, agentId],
    queryFn: () => agentsApi.getConfiguration(agentId, companyId),
    refetchOnMount: "always",
  });
  if (catalog.isError || current.isError)
    return <p role="alert">读取岗位配置失败，请确认登录身份后重新加载。</p>;
  if (!catalog.data || !current.data) return <p role="status">正在读取岗位配置…</p>;
  return <ExecutionForm key={agentId} {...props} config={current.data} catalog={catalog.data} />;
}

function ExecutionForm({
  agentId,
  companyId,
  config,
  catalog,
}: Props & { config: AgentConfigurationResponse; catalog: CollaborationCatalog }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<{
    base: AgentConfigurationResponse;
    settings: CollaborationExecution;
  } | null>(null);
  const [error, setError] = useState("");
  const baseline = draft?.base ?? config;
  const saved = collaborationExecutionSchema.safeParse(baseline.runtimeConfig.collaboration);
  const settings = draft?.settings ??
    saved.data ?? { runner: "statistics", tool: "comparison", precision: 1 };
  const update = (next: Partial<CollaborationExecution>) => {
    setError("");
    setDraft({ base: baseline, settings: { ...settings, ...next } });
  };
  const isModel = settings.runner === "model";
  const save = useMutation({
    mutationFn: (execution: CollaborationExecution | null) => {
      const runtimeConfig = { ...baseline.runtimeConfig };
      if (execution) runtimeConfig.collaboration = execution;
      else delete runtimeConfig.collaboration;
      return agentsApi.update(
        agentId,
        { runtimeConfig, expectedConfigurationRevision: baseline.configurationRevision },
        companyId,
      );
    },
    onSuccess: async () => {
      await Promise.all(
        [
          ["agent-execution-config", companyId, agentId],
          queryKeys.agents.detail(agentId),
          queryKeys.agents.list(companyId),
          queryKeys.agents.configRevisions(agentId),
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      );
      setDraft(null);
    },
    onError: (e: Error & { status?: number }) =>
      setError(
        uiText(
          e.status === 409
            ? "配置已变更，请取消当前编辑并刷新后再试。"
            : "保存失败，请检查设置后重试。",
        ),
      ),
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isModel && !catalog.models.some((m) => m.id === settings.model))
      return setError(uiText("请选择已接入的模型。"));
    const next = collaborationExecutionSchema.safeParse(
      isModel
        ? settings
        : {
            runner: settings.runner,
            tool: settings.tool,
            precision: settings.precision ?? 1,
          },
    );
    if (!next.success) return setError(uiText("请检查岗位工具、参数范围和文本长度。"));
    save.mutate(next.data);
  };
  const nativeModel =
    typeof baseline.adapterConfig.model === "string" ? baseline.adapterConfig.model : null;
  const fallback =
    nativeModel ??
    (catalog.fallback === "statistics"
      ? "按岗位计算销量"
      : catalog.fallback === "model"
        ? "服务默认模型"
        : "尚未配置");
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {isModel ? <Bot className="size-4" /> : <Calculator className="size-4" />}
        <strong>{baseline.name}</strong>
        <span className="text-muted-foreground">
          {saved.success ? "已独立配置" : uiText("当前继承") + " · " + uiText(fallback)}
        </span>
      </div>
      <fieldset disabled={save.isPending} className="space-y-4">
        <div className={row}>
          <label className={field}>
            执行方式
            <NativeSelect
              value={settings.runner}
              onChange={(e) =>
                update(
                  e.target.value === "model"
                    ? { runner: "model", model: settings.model ?? catalog.models[0]?.id }
                    : {
                        runner: "statistics",
                        tool: settings.tool === "none" ? "comparison" : settings.tool,
                      },
                )
              }
            >
              <option value="statistics">本机计算</option>
              <option value="model">模型推理</option>
            </NativeSelect>
          </label>
          <label className={field}>
            岗位工具
            <NativeSelect
              value={settings.tool}
              onChange={(e) => update({ tool: e.target.value as CollaborationExecution["tool"] })}
            >
              {Object.entries(collaborationToolNames)
                .filter(([key]) => isModel || key !== "none")
                .map(([key, name]) => (
                  <option value={key} key={key}>
                    {uiText(name)}
                  </option>
                ))}
            </NativeSelect>
          </label>
        </div>
        <div className={row}>
          {isModel && (
            <label className={field}>
              服务商与模型
              <NativeSelect
                required
                value={settings.model ?? ""}
                onChange={(e) => update({ model: e.target.value })}
              >
                <option value="">请选择已接入模型</option>
                {catalog.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.provider} · {m.model}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}
          {settings.tool !== "none" && (
            <label className={field}>
              变化率小数位数
              <NativeSelect
                value={settings.precision ?? 1}
                onChange={(e) => update({ precision: Number(e.target.value) })}
              >
                {[0, 1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} {currentLanguage() === "en" && n === 1 ? "decimal place" : uiText("位")}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}
        </div>
        {isModel && (
          <>
            {!catalog.models.length && <p role="alert">请先在组织服务中接入可用模型。</p>}
            <div className="grid gap-4 sm:grid-cols-3">
              <label className={field}>
                温度
                <Input
                  type="number"
                  value={numericValue(settings.temperature, 0.2)}
                  min={0}
                  max={2}
                  step={0.1}
                  required
                  onChange={(e) => update({ temperature: e.target.valueAsNumber })}
                />
              </label>
              <label className={field}>
                输出上限（词元）
                <Input
                  type="number"
                  value={numericValue(settings.maxTokens, 768)}
                  min={32}
                  max={4096}
                  required
                  onChange={(e) => update({ maxTokens: e.target.valueAsNumber })}
                />
              </label>
              <label className={field}>
                超时（秒）
                <Input
                  type="number"
                  value={numericValue(settings.timeoutSec, 45)}
                  min={3}
                  max={90}
                  required
                  onChange={(e) => update({ timeoutSec: e.target.valueAsNumber })}
                />
              </label>
            </div>
            <label className={field}>
              协同任务指令
              <Textarea
                rows={2}
                maxLength={2000}
                value={settings.instructions ?? ""}
                placeholder="说明本岗位的职责、交付格式与限制"
                onChange={(e) => update({ instructions: e.target.value })}
              />
            </label>
            <label className={field}>
              岗位参考知识
              <Textarea
                rows={2}
                maxLength={3000}
                value={settings.knowledge ?? ""}
                placeholder="填写允许发给所选模型的业务口径，勿填密钥或个人信息"
                onChange={(e) => update({ knowledge: e.target.value })}
              />
            </label>
          </>
        )}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        保存后用于新任务和退回重做。历史交付保留原配置版本。{" "}
        {isModel && settings.tool !== "none" ? "先计算，再把结果交给模型分析。" : ""}
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {save.isSuccess && !draft && !error && (
        <p role="status" className="text-sm">
          执行配置已保存
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {draft ? (
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={() => {
              setDraft(null);
              setError("");
              save.reset();
            }}
          >
            取消编辑
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            disabled={!saved.success || save.isPending}
            onClick={() => {
              if (window.confirm(uiText("恢复继承配置？"))) save.mutate(null);
            }}
          >
            恢复继承
          </Button>
        )}
        <Button
          type="submit"
          disabled={
            save.isPending ||
            (!draft && saved.success) ||
            Boolean(isModel && !catalog.models.length)
          }
        >
          {save.isPending ? "正在保存…" : "保存执行配置"}
        </Button>
      </div>
    </form>
  );
}
