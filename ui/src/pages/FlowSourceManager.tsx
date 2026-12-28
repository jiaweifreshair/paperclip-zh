import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, FileText, FolderOpen, Plus, RefreshCw } from "lucide-react";
import { CollectionToolbar } from "../components/CollectionToolbar";
import { ToolbarSearch } from "../components/ToolbarSearch";
import { Button } from "../components/ui/button";
import { FlowSourceDocument, SourceScope } from "./FlowSourceDocument";
import { Input } from "../components/ui/input";
import { ANALYTICS_NO_CAPTURE_CLASS } from "../lib/analytics/privacy";
import { parseFeishuLink, sourceLabels, unavailableSource } from "../lib/zhimai-flow-sources";
import {
  connectPluginFeishu, formatPluginOrgError, makeIdempotencyKey, syncPluginFeishuDue, ZHIMAI_PLUGIN_ORG_ID,
  type PluginFeishuSourceMeta, type PluginFlowDefinition, type PluginOrgGovernance,
} from "../lib/zhimai-plugin-org";

type Notice = { kind: "ok" | "err"; text: string };

interface SourceManagerProps {
  companyId: string;
  governance?: PluginOrgGovernance;
  sources: PluginFeishuSourceMeta[];
  loading: boolean;
  failed: boolean;
  isAdmin: boolean;
  disabled: boolean;
  blueprint?: PluginFlowDefinition;
  fromStart: boolean;
  onBack: () => void;
  onToggle: (def: PluginFlowDefinition) => void;
  onSelect: (def: PluginFlowDefinition, sourceId: string) => void;
  onChanged: (notice: Notice) => void;
}

export function FlowSourceManager({
  companyId, governance, sources, loading, failed, isAdmin, disabled,
  blueprint, fromStart, onBack, onToggle, onSelect, onChanged,
}: SourceManagerProps) {
  const [adding, setAdding] = useState(false);
  const [panel, setPanel] = useState<{ id?: string; edit: boolean }>();
  const active = panel?.id ? sources.find(source => source.id === panel.id) : undefined;
  const [query, setQuery] = useState("");
  const roles = useMemo(() => new Map(governance?.identities.map(i => [i.roleKey, i.displayName || i.roleKey])), [governance]);
  const sync = useMutation({
    mutationFn: () => syncPluginFeishuDue(companyId),
    onSuccess: ({ syncedCount }) => onChanged({ kind: "ok", text: syncedCount
      ? `本次检查了 ${syncedCount} 份到期资料，请查看各项同步状态。` : "当前没有到期的资料。" }),
    onError: error => onChanged({ kind: "err", text: formatPluginOrgError(error) }),
  });
  const keyword = query.trim().toLowerCase();
  const filtered = keyword ? sources.filter(s => s.title.toLowerCase().includes(keyword)) : sources;
  const busy = disabled || sync.isPending;
  const addButton = isAdmin && <div className="flex flex-wrap items-center gap-2">
    <Button size="sm" variant="outline" disabled={busy} onClick={() => setAdding(true)}>添加飞书资料</Button>
    <Button size="sm" disabled={busy} onClick={() => setPanel({ edit: true })}><Plus />新建资料</Button>
  </div>;
  if (panel && governance && !failed && (panel.id ? active && !unavailableSource(active) : isAdmin)) {
    return <section aria-label="资料管理" className="mt-6">
      <FlowSourceDocument companyId={companyId} source={active} roles={roles} editing={panel.edit}
        isAdmin={isAdmin} disabled={busy} onBack={() => setPanel(undefined)} onSaved={rev => {
          setPanel(undefined);
          setQuery("");
          onChanged({ kind: "ok", text: `资料已保存第 ${rev} 版。` });
        }} />
    </section>;
  }

  return (
    <section aria-label="资料管理" className="mt-6 flex flex-col gap-5">
      {blueprint && !adding && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted/40 p-4">
        <div className="flex flex-col gap-1">
          <h2 className="break-words text-base font-semibold">{blueprint.name} · 引用资料{blueprint.requireSource ? "必选" : "可选"}</h2>
          <p className="text-sm text-muted-foreground">
            {blueprint.requireSource ? "发起时须选一份资料，或通过业务编号匹配有效资料。" : "发起时可以不关联资料。"}
            {isAdmin && "修改规则只影响此蓝图的新流程。"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft />{fromStart ? "返回发起页" : "返回流程蓝图"}</Button>
          {isAdmin && <Button size="sm" variant="outline" disabled={busy} onClick={() => onToggle(blueprint)}>
            {blueprint.requireSource ? "改为可选" : "设为必选"}
          </Button>}
        </div>
      </div>}

      {loading && <p role="status" className="text-sm text-muted-foreground">正在读取资料…</p>}
      {failed && <p role="alert" className="text-sm text-destructive">资料读取失败，请检查组织权限和连接后刷新。</p>}
      {governance && (adding && isAdmin ? (
        <ConnectSource companyId={companyId} roles={roles} disabled={busy}
          onCancel={() => setAdding(false)} onSaved={message => {
            setAdding(false);
            setQuery("");
            onChanged(message);
          }} />
      ) : <>
        {sources.length > 0 && <CollectionToolbar ariaLabel="资料操作"
          context={<h2 className="text-base font-semibold">业务资料 · {sources.length}</h2>}
          search={<ToolbarSearch query={query} onQueryChange={setQuery}
            label="搜索资料" placeholder="搜索资料名称" clearLabel="清空搜索" />}
          actions={isAdmin && <>
            {sources.some(s => s.sourceType !== "manual") && <Button size="sm" variant="ghost" disabled={busy} onClick={() => sync.mutate()}>
              <RefreshCw />{sync.isPending ? "正在同步…" : "同步到期资料"}
            </Button>}
            {addButton}
          </>} />}
        {!sources.length && !failed && (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <FolderOpen className="size-10 text-muted-foreground" aria-hidden />
            <h2 className="text-base font-medium">{isAdmin ? "还没有资料" : "暂无你可以查看的资料"}</h2>
            <p className="max-w-prose text-sm text-muted-foreground">
              {isAdmin ? "直接新建资料，或从飞书接入文档、知识库、多维表格和会议纪要。保存时可指定哪些岗位能查看和引用。" : "请联系组织管理员添加资料，并为你的岗位授权。"}
            </p>
            {addButton}
          </div>
        )}
        {sources.length > 0 && !filtered.length && <p className="text-sm text-muted-foreground">没有找到匹配的资料，请换个关键词。</p>}
        <div className="divide-y divide-border">
          {filtered.map(source => {
            const reason = unavailableSource(source);
            return <article key={source.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div className="flex min-w-0 flex-col gap-1">
                <h3 className="flex items-center gap-2 break-all text-sm font-semibold"><FileText className="size-4 shrink-0" />{source.title || "飞书资料"}</h3>
                <p className="break-words text-xs leading-relaxed text-muted-foreground">
                  {sourceLabels[source.sourceType] ?? "飞书资料"} · 第 {source.rev} 版 · {source.grants.length
                    ? source.grants.map(key => roles.get(key) ?? key).join("、") : "全部岗位"}
                  {source.syncToWiki ? " · 同步至组织知识库" : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className={reason ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{reason || "可引用"}</span>
                <Button size="sm" variant="ghost" disabled={busy || !!reason}
                  onClick={() => setPanel({ id: source.id, edit: false })}>查看</Button>
                {isAdmin && source.sourceType === "manual" && <Button size="sm" variant="outline" disabled={busy || !!reason}
                  onClick={() => setPanel({ id: source.id, edit: true })}>编辑</Button>}
                {blueprint && <Button size="sm" variant="outline" disabled={busy || !blueprint.enabled || !!reason}
                  onClick={() => onSelect(blueprint, source.id)}>选用资料</Button>}
              </div>
            </article>;
          })}
        </div>
      </>)}
    </section>
  );
}

function ConnectSource({ companyId, roles, disabled, onCancel, onSaved }: {
  companyId: string;
  roles: Map<string, string>;
  disabled: boolean;
  onCancel: () => void;
  onSaved: (notice: Notice) => void;
}) {
  const [url, setUrl] = useState("");
  const [allRoles, setAllRoles] = useState(false);
  const [grants, setGrants] = useState(() => new Set<string>());
  const [sourceKey] = useState(() => makeIdempotencyKey("feishu"));
  const [submitted, setSubmitted] = useState(false);
  const location = parseFeishuLink(url);
  const invalid = typeof location === "string" ? location
    : !allRoles && (!grants.size || [...grants].some(key => !roles.has(key))) ? "请至少选择一个岗位，或明确选择全部岗位。" : "";
  const connect = useMutation({
    mutationFn: (params: Parameters<typeof connectPluginFeishu>[1]) => connectPluginFeishu(companyId, params),
    onSuccess: result => {
      if (result.status === "synced") {
        onSaved({ kind: "ok", text: "飞书资料已接入并同步成功。" });
        return;
      }
      const hint = result.status === "config_error" ? "请检查智脉组织插件的飞书应用配置和链接。"
        : result.status === "revoked" ? "请给飞书应用授予该资料的读取权限。"
        : result.status === "review_required" ? "资料内容发生变更，请管理员复核。" : "请刷新并检查同步状态。";
      onSaved({ kind: "err", text: "本次未能同步为可用资料。" + hint });
    },
  });
  const busy = disabled || connect.isPending;
  return <form className="flex max-w-2xl flex-col gap-5" onSubmit={event => {
    event.preventDefault();
    setSubmitted(true);
    if (busy || invalid || typeof location === "string") return;
    connect.mutate({ ...location, sourceKey, grants: allRoles ? [] : [...grants] });
  }}>
    <header className="flex flex-col gap-1">
      <h2 className="text-base font-semibold">添加飞书资料</h2>
      <p className="text-sm text-muted-foreground">
        首次接入前，请在<Link className="text-foreground underline underline-offset-4"
          relative="path" to={`../company/settings/instance/plugins/${ZHIMAI_PLUGIN_ORG_ID}`}
          target="_blank" rel="noopener noreferrer">插件设置</Link>中配置飞书应用，并授权应用读取这份资料。
      </p>
    </header>
    <label className="flex flex-col gap-2 text-sm">
      资料链接
      <Input className={ANALYTICS_NO_CAPTURE_CLASS} name="sourceUrl" type="text" inputMode="url" autoComplete="off"
        placeholder="粘贴飞书或 Lark 链接" disabled={busy} value={url}
        onChange={event => setUrl(event.target.value)} />
    </label>
    <SourceScope roles={roles} allRoles={allRoles} setAllRoles={setAllRoles} grants={grants} setGrants={setGrants} busy={busy} />
    {submitted && invalid && <p role="alert" className="text-sm text-destructive">{invalid}</p>}
    {connect.isError && <p role="alert" className="text-sm text-destructive">接入失败，请检查资料链接、应用配置和管理权限后重试。</p>}
    <footer className="flex items-center justify-between gap-3">
      <Button type="button" size="sm" variant="ghost" disabled={connect.isPending} onClick={onCancel}>取消</Button>
      <Button type="submit" size="sm" disabled={busy}>{connect.isPending ? "正在同步…" : "接入并同步"}</Button>
    </footer>
  </form>;
}
