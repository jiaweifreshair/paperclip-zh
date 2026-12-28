import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { ArrowLeft, Copy, Pencil } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { NativeSelect } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { ANALYTICS_NO_CAPTURE_CLASS } from "../lib/analytics/privacy";
import { sourceLabels } from "../lib/zhimai-flow-sources";
import {
  formatPluginOrgError, readPluginSource, savePluginSource,
  type PluginFeishuSourceMeta, type PluginSourceDocument,
} from "../lib/zhimai-plugin-org";

export function SourceScope({ roles, allRoles, setAllRoles, grants, setGrants, busy }: {
  roles: Map<string, string>;
  allRoles: boolean;
  setAllRoles: (value: boolean) => void;
  grants: Set<string>;
  setGrants: Dispatch<SetStateAction<Set<string>>>;
  busy: boolean;
}) {
  const choices = new Map(roles);
  for (const key of grants) if (!choices.has(key)) choices.set(key, key + "（已失效）");
  return <>
    <label className="flex flex-col gap-2 text-sm">
      可引用的岗位
      <NativeSelect name="scope" className="text-base md:text-sm" disabled={busy} value={allRoles ? "all" : "roles"}
        onChange={event => setAllRoles(event.target.value === "all")}>
        <option value="roles">仅指定岗位</option><option value="all">全部岗位</option>
      </NativeSelect>
    </label>
    {!allRoles && <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
      {Array.from(choices, ([key, name]) => <label key={key} className="inline-flex items-center gap-2 text-sm">
        <Checkbox aria-label={name} checked={grants.has(key)} disabled={busy}
          onCheckedChange={checked => setGrants(prev => {
            const next = new Set(prev);
            if (checked) next.add(key);
            else next.delete(key);
            return next;
          })} />
        {name}
      </label>)}
    </div>}
  </>;
}

type Props = {
  companyId: string;
  source?: PluginFeishuSourceMeta;
  roles: Map<string, string>;
  editing: boolean;
  isAdmin: boolean;
  disabled: boolean;
  onBack: () => void;
  onSaved: (rev: number) => void;
};

export function FlowSourceDocument(props: Props) {
  const { source, companyId, isAdmin, disabled, roles, onBack } = props;
  const [document, setDocument] = useState<PluginSourceDocument>();
  const [editing, setEditing] = useState(props.editing);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const sourceId = source?.id;
  // Keep the body out of the shared query cache and discard late responses on navigation.
  useEffect(() => {
    if (!sourceId) return;
    let active = true;
    setError("");
    readPluginSource(companyId, sourceId).then(doc => {
      if (!active) return;
      if (doc.id !== sourceId || typeof doc.body !== "string") throw new Error("资料返回异常，请重新读取。");
      setDocument(doc);
    }).catch(err => { if (active) setError(formatPluginOrgError(err)); });
    return () => { active = false; };
  }, [companyId, sourceId, retry]);

  if (source && !document) return <div className="flex flex-wrap items-center gap-3">
    <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft />返回资料列表</Button>
    {error ? <><p role="alert" className="text-sm text-destructive">{error}</p>
      <Button variant="outline" size="sm" onClick={() => setRetry(n => n + 1)}>重试</Button></>
      : <p role="status" className="text-sm text-muted-foreground">正在读取正文…</p>}
  </div>;
  if (isAdmin && editing) return <SourceEditor {...props} document={document}
    onBack={() => document ? setEditing(false) : onBack()} />;
  if (!document) return null;
  const manual = document.sourceType === "manual";
  return <article className={`${ANALYTICS_NO_CAPTURE_CLASS} flex max-w-3xl flex-col gap-4`}>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft />返回资料列表</Button>
      {isAdmin && <Button size="sm" variant="outline" disabled={disabled} onClick={() => setEditing(true)}>
        {manual ? <><Pencil />编辑资料</> : <><Copy />另存为副本</>}
      </Button>}
    </header>
    <div className="space-y-1">
      <h2 className="break-all text-xl font-semibold">{document.title}</h2>
      <p className="text-sm text-muted-foreground">
        {sourceLabels[document.sourceType]} · 第 {document.rev} 版 · {document.grants.length
          ? document.grants.map(key => roles.get(key) ?? key).join("、") : "全部岗位"}
      </p>
    </div>
    {!manual && <p className="text-sm text-muted-foreground">这里显示最近同步的内容。请在飞书修改原件。{isAdmin && "副本独立保存，不再跟随原件更新。"}</p>}
    <div className="whitespace-pre-wrap break-words border-t border-border pt-4 text-sm leading-7">{document.body}</div>
  </article>;
}

function SourceEditor({ companyId, roles, disabled, onBack, onSaved, document }: Props & { document?: PluginSourceDocument }) {
  const copy = document && document.sourceType !== "manual";
  const [title, setTitle] = useState(copy ? (document.title.slice(0, 115) + "（副本）") : document?.title ?? "");
  const [body, setBody] = useState(document?.body ?? "");
  const [allRoles, setAllRoles] = useState(document?.grants.length === 0);
  const [grants, setGrants] = useState(() => new Set(document?.grants));
  const [submitted, setSubmitted] = useState(false);
  const save = useMutation({
    gcTime: 0,
    mutationFn: () => {
      const fields = { title: title.trim(), body, grants: allRoles ? [] : [...grants] };
      return savePluginSource(companyId, document && !copy
        ? { ...fields, sourceId: document.id, expectedRev: document.rev }
        : fields);
    },
    onSuccess: result => onSaved(result.rev),
  });
  const busy = disabled || save.isPending;
  const invalid = !title.trim() || title.length > 120 ? "请填写 120 字以内的资料名称。"
    : !body.trim() || body.length > 50000 ? "请填写 50000 字以内的正文。"
    : !allRoles && !grants.size ? "请至少选择一个岗位，或明确选择全部岗位。"
    : !allRoles && [...grants].some(key => !roles.has(key)) ? "请取消勾选已失效的岗位。" : "";
  const failure = save.isError ? formatPluginOrgError(save.error) : "";
  return <form className={`${ANALYTICS_NO_CAPTURE_CLASS} flex max-w-3xl flex-col gap-5`} onSubmit={event => {
    event.preventDefault();
    setSubmitted(true);
    if (!busy && !invalid) save.mutate();
  }}>
    <header className="space-y-1">
      <h2 className="text-base font-semibold">{copy ? "另存为副本" : document ? `编辑资料 · 第 ${document.rev} 版` : "新建资料"}</h2>
      <p className="text-sm text-muted-foreground">
        {copy && "副本不会修改飞书原件。"}已授权岗位和对应的 AI 神经元可按权限读取正文。保存后不会自动发布到共享 Wiki。
      </p>
      {document && !copy && <p className="text-sm text-muted-foreground">修改正文或岗位权限后，使用旧版的进行中流程将暂停核验。请先确认相关流程已处理完毕。</p>}
    </header>
    <label className="flex flex-col gap-2 text-sm">资料名称
      <Input name="sourceTitle" autoComplete="off" placeholder="例如，售后复核流程" value={title} maxLength={120}
        disabled={busy} onChange={event => setTitle(event.target.value)} />
    </label>
    <label className="flex flex-col gap-2 text-sm">正文
      <Textarea name="sourceBody" className="min-h-52 max-h-[50vh] leading-relaxed" placeholder="输入或粘贴正文，请勿填写密码、密钥等凭证。"
        value={body} disabled={busy} onChange={event => setBody(event.target.value)} />
      <span className="self-end text-xs tabular-nums text-muted-foreground">{body.length} / 50000</span>
    </label>
    <SourceScope roles={roles} allRoles={allRoles} setAllRoles={setAllRoles} grants={grants} setGrants={setGrants} busy={busy} />
    {submitted && invalid && <p role="alert" className="text-sm text-destructive">{invalid}</p>}
    {failure && <p role="alert" className="text-sm text-destructive">
      {/版本|revision conflict|concurrent update/i.test(failure) ? "资料版本已更新。请先复制保留草稿，再返回列表刷新并重新编辑。" : failure}
    </p>}
    <footer className="flex items-center justify-between gap-3">
      <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={onBack}>取消</Button>
      <Button type="submit" size="sm" disabled={busy}>{save.isPending ? "正在保存…" : "保存资料"}</Button>
    </footer>
  </form>;
}
