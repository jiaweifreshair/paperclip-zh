import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ArrowRight, ChevronDown, Pause, Pencil, Play, Plus, Send } from "lucide-react";
import { AgentAvatar } from "../components/AgentAvatar";
import { ZhimaiGanglion } from "../components/icons/zhimai-colleague";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import {
  formatPluginOrgError, savePluginGanglion,
  type GanglionDefinition, type PluginOrgGovernance, type PluginOrgIdentity,
} from "../lib/zhimai-plugin-org";

function unavailable(identity?: PluginOrgIdentity) {
  if (!identity) return "岗位已移除";
  if (identity.ownedByCompany === false) return "非本组织岗位";
  if (identity.status !== "active") return "已暂停";
  return identity.agentId ? "" : "未绑定";
}

function Member({ role, identity }: { role: string; identity?: PluginOrgIdentity }) {
  const name = identity?.displayName || role;
  const reason = unavailable(identity);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <AgentAvatar agent={{ id: identity?.agentId ?? undefined, name }} size={24} muted={!!reason} />
      <span className="break-all">{name}</span>
      {reason && <span className="shrink-0 text-xs text-muted-foreground">{reason}</span>}
    </span>
  );
}

interface ManagerProps {
  companyId: string;
  definitions: GanglionDefinition[];
  governance?: PluginOrgGovernance;
  isAdmin: boolean;
  disabled: boolean;
  onToggle: (def: GanglionDefinition) => void;
  onConfigure?: (def?: GanglionDefinition) => void;
  onStart: (def: GanglionDefinition) => void;
  onGovernance: () => void;
  onSaved: (message: string) => void;
}

export function GanglionManager({
  companyId, definitions, governance, isAdmin, disabled, onToggle, onConfigure, onStart, onGovernance, onSaved,
}: ManagerProps) {
  // Freeze the revision opened by this editor. A background read must not advance its write fence.
  const [editing, setEditing] = useState<GanglionDefinition | "new" | null>(null);
  const roles = useMemo(() => new Map(governance?.identities.map(identity => [identity.roleKey, identity])), [governance]);
  const ready = new Set([...roles.values()].filter(id => !unavailable(id)).map(id => id.agentId)).size;

  if (editing && isAdmin) {
    return (
      <GanglionEditor companyId={companyId} definition={editing === "new" ? undefined : editing}
        roles={roles} disabled={disabled} onCancel={() => setEditing(null)}
        onSaved={message => { setEditing(null); onSaved(message); }} />
    );
  }

  return (
    <section className="mt-6 flex flex-col gap-4" aria-label="神经节管理">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <ZhimaiGanglion className="size-7" />{definitions.length} 个神经节
          </h2>
          <p className="text-sm text-muted-foreground">主协调神经元根据目标分派工作、汇总成果。一个 AI神经元可以加入多个神经节。</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onGovernance}>管理岗位<ArrowRight /></Button>
          {isAdmin && <Button size="sm" disabled={disabled || ready < 2} onClick={() => onConfigure ? onConfigure() : setEditing("new")}>
            <Plus />创建神经节
          </Button>}
        </div>
      </header>
      {governance && !isAdmin && <p className="text-sm text-muted-foreground">仅组织管理员可以创建神经节、编辑成员和更改启用状态。</p>}
      {isAdmin && ready < 2 && <p className="text-sm text-muted-foreground">请在岗位治理中先启用并绑定至少两个 AI神经元。</p>}
      {!definitions.length && <p className="py-8 text-center text-sm text-muted-foreground">
        {isAdmin ? "还没有神经节。创建后即可向它下达目标。" : "当前组织还没有神经节。"}
      </p>}
      <div className="divide-y divide-border">
        {definitions.map(def => {
          const { leadRole, memberRoles, sop, mission } = def.ganglion;
          const blocked = !!governance && memberRoles.some(key => unavailable(roles.get(key)));
          return (
            <article key={def.id} className="flex flex-col gap-3 py-5" aria-label={def.name}>
              <header className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="break-all text-base font-semibold">{def.name}</h3>
                  <span className="text-xs text-muted-foreground">
                    {!def.enabled ? "已暂停" : blocked ? "成员待恢复" : "已启用"} · {memberRoles.length} 个 AI神经元 · <span className="font-mono">{def.version}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {isAdmin && <>
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onConfigure ? onConfigure(def) : setEditing(def)}><Pencil />{onConfigure ? "配置协同" : "编辑"}</Button>
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onToggle(def)}>
                      {def.enabled ? <><Pause />暂停</> : <><Play />恢复</>}
                    </Button>
                  </>}
                  <Button size="sm" variant="outline" disabled={disabled || !def.enabled || blocked} onClick={() => onStart(def)}>
                    <Send />下达目标
                  </Button>
                </div>
              </header>
              <p className="whitespace-pre-wrap break-words text-sm">{mission}</p>
              {governance && <div className="flex flex-wrap items-center gap-4 text-sm">
                <span className="inline-flex items-center gap-2 font-medium">
                  <span className="text-xs text-muted-foreground">主协调</span>
                  <Member role={leadRole} identity={roles.get(leadRole)} />
                </span>
                {memberRoles.filter(key => key !== leadRole).map(key => <Member key={key} role={key} identity={roles.get(key)} />)}
              </div>}
              <details className="group text-sm">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground">
                  <ChevronDown className="size-4 group-open:rotate-180" />协作步骤与验收标准
                </summary>
                <p className="max-w-prose whitespace-pre-wrap break-words pt-2 leading-relaxed">{sop}</p>
              </details>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function GanglionEditor({ companyId, definition, roles, disabled, onCancel, onSaved }: {
  companyId: string;
  definition?: GanglionDefinition;
  roles: Map<string, PluginOrgIdentity>;
  disabled: boolean;
  onCancel: () => void;
  onSaved: ManagerProps["onSaved"];
}) {
  const [name, setName] = useState(definition?.name ?? "");
  const [mission, setMission] = useState(definition?.ganglion.mission ?? "");
  const [sop, setSop] = useState(definition?.ganglion.sop ?? "");
  const [leadRole, setLead] = useState(definition?.ganglion.leadRole ?? "");
  const [members, setMembers] = useState(() => new Set(definition?.ganglion.memberRoles));
  const [submitted, setSubmitted] = useState(false);
  const keys = [...new Set([...roles.keys(), ...members])];
  const invalidMember = [...members].some(key => unavailable(roles.get(key)));
  const distinctAgents = new Set([...members].map(key => roles.get(key)?.agentId)).size;
  const error = !name.trim() ? "请填写神经节名称。" : !mission.trim() ? "请填写使命。"
    : !leadRole ? "请选择主协调神经元。" : invalidMember ? "请替换或取消勾选不可用的成员。"
    : members.size < 2 ? "除主协调神经元外，请至少再选择一个成员。" : members.size > 32 ? "一个神经节最多支持 32 个成员。"
    : distinctAgents !== members.size ? "所选岗位须绑定不同的 AI神经元。"
    : !sop.trim() ? "请填写协作步骤与验收标准。" : "";
  const save = useMutation({
    mutationFn: () => {
      const params = { name: name.trim(), mission: mission.trim(), sop: sop.trim(), leadRole, memberRoles: [...members] };
      return savePluginGanglion(companyId, definition
        ? { ...params, scene: definition.scene, expectedRev: definition.rev } : params);
    },
    onSuccess: () => onSaved(`已${definition ? "更新" : "创建"}神经节「${name.trim()}」。`),
  });
  const busy = disabled || save.isPending;
  return (
    <form className="mt-6 flex max-w-4xl flex-col gap-5 text-sm" noValidate onSubmit={event => {
      event.preventDefault();
      setSubmitted(true);
      if (!busy && !error) save.mutate();
    }}>
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ZhimaiGanglion className="size-7" />{definition ? "编辑神经节" : "创建神经节"}
      </h2>
      <fieldset className="flex min-w-0 flex-col gap-4" disabled={busy}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-2">神经节名称
            <Input name="name" required maxLength={140} value={name} onChange={event => setName(event.target.value)}
              placeholder="例如，直播复盘组" aria-invalid={submitted && !name.trim()} />
          </label>
          <label className="flex flex-col gap-2">主协调神经元
            <select name="leadRole" required value={leadRole} aria-invalid={submitted && !leadRole}
              className="h-9 rounded-md border border-input bg-background px-3 text-base md:text-sm"
              onChange={event => {
                const next = event.target.value;
                setLead(next);
                setMembers(new Set(members).add(next));
              }}>
              <option value="" disabled>选择负责分工和汇总的神经元</option>
              {keys.map(key => <option key={key} value={key} disabled={!!unavailable(roles.get(key))}>
                {roles.get(key)?.displayName || key}
              </option>)}
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-2">使命
          <Textarea name="mission" required maxLength={500} value={mission} onChange={event => setMission(event.target.value)}
            placeholder="这个神经节长期负责什么？例如，找出直播转化下滑的原因并提出改进建议。" aria-invalid={submitted && !mission.trim()} />
        </label>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend>成员（已选 {members.size} 个）</legend>
          <p className="text-xs text-muted-foreground">主协调神经元自动加入。至少再选择一个成员，已加入其他神经节的成员也可以选择。</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {keys.map(key => {
              const identity = roles.get(key);
              const selected = members.has(key);
              const isLead = key === leadRole;
              return (
                <label key={key} className={`flex items-center gap-2 rounded-md border p-3 ${selected ? "border-primary bg-muted" : "border-border hover:bg-accent"}`}>
                  <Checkbox checked={selected} disabled={busy || isLead || (!selected && !!unavailable(identity))}
                    aria-label={identity?.displayName || key} onCheckedChange={checked => {
                      const next = new Set(members);
                      if (checked === true) next.add(key);
                      else next.delete(key);
                      setMembers(next);
                    }} />
                  <Member role={key} identity={identity} />
                  {isLead && <span className="ml-auto shrink-0 text-xs text-muted-foreground">主协调</span>}
                </label>
              );
            })}
          </div>
        </fieldset>
        <label className="flex flex-col gap-2">协作步骤与验收标准（SOP）
          <Textarea name="sop" required rows={4} maxLength={4000} value={sop} onChange={event => setSop(event.target.value)}
            placeholder="写明分工顺序、需要核对的证据和最终交付要求。" aria-invalid={submitted && !sop.trim()} />
        </label>
      </fieldset>
      {submitted && error ? <p role="alert" className="text-destructive">{error}</p>
        : save.isError && <p role="alert" className="text-destructive">{formatPluginOrgError(save.error)}</p>}
      <footer className="flex items-center justify-between gap-3">
        <Button type="button" variant="ghost" disabled={save.isPending} onClick={onCancel}>取消</Button>
        <Button type="submit" disabled={busy}>{save.isPending ? "正在保存…" : "保存神经节"}</Button>
      </footer>
    </form>
  );
}
