import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Building2, Workflow } from "lucide-react";
import { accessApi } from "../../api/access";
import { Button } from "../../components/ui/button";
import type {
  GanglionDefinition,
  PluginFlowCase,
  PluginOrgGovernance,
} from "../../lib/zhimai-plugin-org";

// The native board can be updated ahead of the organization server. In that
// window never present a local board principal as an employee of the tenant.
export function CompanyAssignments({
  companyId,
  governance,
  ganglions,
  cases,
  assign,
  disabled,
  isAdmin,
  avatar,
  onOpen,
  onStart,
  caseLabel,
}: {
  companyId: string;
  governance?: PluginOrgGovernance;
  ganglions: GanglionDefinition[];
  cases: PluginFlowCase[];
  assign: (userId: string, roleKey: string, grant: boolean) => void;
  disabled: boolean;
  isAdmin: boolean;
  avatar: (key: string, name: string) => ReactNode;
  onOpen: (item: PluginFlowCase) => void;
  onStart: (def: GanglionDefinition) => void;
  caseLabel: (item: PluginFlowCase) => string;
}) {
  const waiting = import.meta.env.VITE_ZHIMAI_DIRECTORY === "jeecg";
  const [chosen, choose] = useState("");
  const [scene, selectScene] = useState("");
  const [byGroup, setByGroup] = useState(waiting);
  const directory = useQuery({
    queryKey: ["company-user-directory", companyId],
    queryFn: () => accessApi.listUserDirectory(companyId),
    retry: false,
    enabled: isAdmin && !waiting,
  });

  if (!isAdmin && governance)
    return <p className="mt-6 text-sm">请联系当前组织的协同管理员分配岗位。</p>;
  if (!governance || (!waiting && directory.isPending))
    return (
      <p className="mt-6 text-sm" role="status">
        正在读取协同分工…
      </p>
    );
  if (!waiting && directory.isError)
    return (
      <p className="mt-6 text-sm" role="alert">
        无法读取当前组织成员，请确认组织权限后重试。
        <Button variant="ghost" onClick={() => void directory.refetch()}>
          重试
        </Button>
      </p>
    );
  const people = waiting
    ? []
    : (directory.data?.users ?? []).filter((p) => p.status === "active");
  const current = people.find((p) => p.principalId === chosen) ?? people[0];
  const assigned = new Set(
    governance.memberRoles
      .filter((r) => r.status === "active" && r.userId === current?.principalId)
      .map((r) => r.roleKey),
  );
  const group = ganglions.find((g) => g.scene === scene) ?? ganglions[0];
  const roles = new Map(governance.identities.map((n) => [n.roleKey, n]));
  const eligible = (key: string) => {
    const n = roles.get(key);
    return !!n?.agentId && n.status === "active" && n.ownedByCompany !== false;
  };
  const recent = cases
    .filter((c) => c.scene === group?.scene)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const keys =
    byGroup && group
      ? [
          group.ganglion.leadRole,
          ...group.ganglion.memberRoles.filter(
            (r) => r !== group.ganglion.leadRole,
          ),
        ]
      : [...roles.keys()];
  return (
    <section className="mt-5 space-y-5">
      {waiting && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-border bg-muted/30 p-4 text-sm"
        >
          <Building2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <strong>等待接入组织目录</strong>
            <p className="mt-1 text-muted-foreground">
              可查看现有岗位、神经节和任务记录。连接正式 JeecgBoot
              后，可为在职成员配置负责人、复核人和决策人。
            </p>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-lg bg-muted p-1">
          <Button
            size="sm"
            variant={!byGroup ? "outline" : "ghost"}
            aria-pressed={!byGroup}
            onClick={() => setByGroup(false)}
          >
            {waiting ? "全部 Agent" : "人员与 Agent"}
          </Button>
          <Button
            size="sm"
            variant={byGroup ? "outline" : "ghost"}
            aria-pressed={byGroup}
            onClick={() => setByGroup(true)}
          >
            按神经节
          </Button>
        </div>
        <span className="text-xs text-muted-foreground">
          {!waiting && `${people.length} 位成员 · `}
          {roles.size} 个岗位 · {ganglions.length} 个神经节
        </span>
      </div>
      <div
        className={
          waiting && !byGroup
            ? ""
            : "grid items-start gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]"
        }
      >
        {(!waiting || byGroup) && (
          <aside className="grid min-w-0 gap-1.5">
            {!waiting && (
              <>
                <h2 className="mb-1 text-sm font-medium">组织成员</h2>
                {!current && (
                  <p className="text-sm text-muted-foreground">
                    暂无可分配成员，请先关联人员目录。
                  </p>
                )}
                {people.map((p) => (
                  <Button
                    key={p.principalId}
                    aria-pressed={p === current}
                    className="justify-start"
                    variant={p === current ? "secondary" : "ghost"}
                    onClick={() => choose(p.principalId)}
                  >
                    <span className="truncate">
                      {p.user?.name || p.principalId}
                    </span>
                  </Button>
                ))}
              </>
            )}
            {byGroup && (
              <>
                <h2 className="mb-1 text-sm font-medium">神经节</h2>
                {ganglions.map((g) => (
                  <Button
                    key={g.scene}
                    aria-pressed={g === group}
                    variant={g === group ? "secondary" : "ghost"}
                    className="h-auto justify-start px-3 py-3"
                    onClick={() => selectScene(g.scene)}
                  >
                    <Workflow className="size-4 shrink-0" />
                    <span className="truncate">{g.name}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {g.ganglion.memberRoles.length}
                    </span>
                  </Button>
                ))}
              </>
            )}
          </aside>
        )}
        <div className="min-w-0 divide-y divide-border/60">
          {byGroup && !group ? (
            <p className="py-4 text-sm">暂无神经节。</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 pb-3">
                <div className="min-w-0 flex-1">
                  <h2 className="font-medium">
                    {byGroup && group
                      ? group.name
                      : current
                        ? (current.user?.name || current.principalId) +
                          " 的协同分工"
                        : "Agent 与岗位"}
                  </h2>
                  {byGroup && group && (
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">
                      {group.enabled ? "" : "已暂停 · "}
                      {group.ganglion.mission}
                    </p>
                  )}
                  {current && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {byGroup
                        ? `为 ${current.user?.name || current.principalId} 配置岗位。`
                        : "一人可任职多个岗位。"}
                      同一岗位的任职对所有关联神经节生效。
                    </p>
                  )}
                </div>
                {byGroup && group && !waiting && (
                  <Button
                    size="sm"
                    disabled={
                      disabled || !group.enabled || !keys.every(eligible)
                    }
                    onClick={() => onStart(group)}
                  >
                    发起任务
                    <ArrowRight />
                  </Button>
                )}
              </div>
              {keys.map((key) => {
                const n = roles.get(key);
                const held = assigned.has(key);
                const name = n?.displayName ?? key;
                const groups = ganglions
                  .filter((g) => g.ganglion.memberRoles.includes(key))
                  .map((g) => g.name);
                return (
                  <div key={key} className="flex items-center gap-3 py-3">
                    {avatar(key, name)}
                    <div className="min-w-0 flex-1">
                      <strong className="text-sm">{name}</strong>
                      {byGroup && key === group?.ganglion.leadRole && (
                        <span className="ml-2 rounded bg-primary/10 px-2 py-1 text-xs text-primary">
                          主协调
                        </span>
                      )}
                      <span className="ml-2 text-xs text-muted-foreground">
                        {held && "已任职 "}
                        {!eligible(key) &&
                          (n?.status === "paused" ? "已暂停" : "待绑定 Agent")}
                      </span>
                      {!byGroup && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {groups.length
                            ? "参与神经节 · " + groups.join("、")
                            : "独立神经元"}
                        </p>
                      )}
                    </div>
                    {current && (
                      <Button
                        size="sm"
                        variant={held ? "outline" : "default"}
                        disabled={disabled || (!held && !eligible(key))}
                        onClick={() => assign(current.principalId, key, !held)}
                      >
                        {held ? "解除任职" : "分配岗位"}
                      </Button>
                    )}
                  </div>
                );
              })}
              {!keys.length && (
                <p className="py-5 text-sm">请先在岗位治理中绑定 Agent。</p>
              )}
              {byGroup && group && (
                <div className="pt-4">
                  <h3 className="text-sm font-medium">近期任务</h3>
                  {!recent.length && (
                    <p className="py-3 text-xs text-muted-foreground">
                      暂无任务记录
                    </p>
                  )}
                  {recent.slice(0, 5).map((c) => (
                    <button
                      key={c.id}
                      className="flex w-full items-center gap-3 rounded-lg py-3 text-left text-sm hover:bg-muted/50"
                      onClick={() => onOpen(c)}
                    >
                      <span>#{c.id.slice(0, 8).toUpperCase()}</span>
                      <span className="text-xs text-muted-foreground">
                        {new Date(c.updatedAt).toLocaleString("zh-CN")}
                      </span>
                      <span className="ml-auto">{caseLabel(c)}</span>
                      <ArrowRight className="size-4" />
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
