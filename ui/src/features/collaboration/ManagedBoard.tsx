import { uiText } from "@/i18n/workbench";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bot,
  Building2,
  History,
  PanelsTopLeft,
  Workflow,
  ClipboardList,
  SquarePen,
  Search,
  MessagesSquare,
  Target,
  FolderOpen,
  Repeat,
  Boxes,
  Unplug,
  Package,
  Wallet,
  ListChecks,
  Inbox,
  BadgeCheck,
  Sparkles,
  BrainCircuit,
} from "lucide-react";
import { menu, menuActive } from "./managed-menu.mjs";
import { useLocation } from "@/lib/router";
import { SidebarNavItem } from "../../components/SidebarNavItem";
import { SidebarBrand } from "../../components/ZhimaiBrand";
import { LanguagePicker } from "@/i18n/LanguagePicker";
import { useDialogActions } from "@/context/DialogContext";
import { useCompany } from "../../context/CompanyContext";
import { Workspace } from "./Workspace.jsx";
import { useBoardAssistant } from "./BoardAssistantAccess";
import { GanglionEditor } from "./GanglionEditor";
import { OrganizationModelMenu } from "./OrganizationModelMenu";
import css from "./style.css?inline";

export const managed = import.meta.env.MODE === "organization";

// The existing private board keeps its own task engine. Only the collaboration
// panel for this loopback deployment uses the tenant-scoped directory.
export function rehearsalBoard(companyId: string) {
  return (
    import.meta.env.VITE_ZHIMAI_TRIAL_TENANT === "733" &&
    companyId === "f0de733f-ffaa-413a-8556-f9c07a817c71" &&
    window.location.origin === "http://127.0.0.1:43129"
  );
}

export function ManagedBoardSidebar() {
  const { selectedCompany } = useCompany();
  const { openNewIssue } = useDialogActions();
  const locationState = useLocation();
  const icons = { dashboard: PanelsTopLeft, assistant: Sparkles, chat: MessagesSquare, tasks: ListChecks, inbox: Inbox, workflow: Workflow, projects: FolderOpen, goals: Target, routines: Repeat, artifacts: Package, agents: Bot, skills: Boxes, plugins: Unplug, model: BrainCircuit, organization: Building2, activity: History, costs: Wallet };
  const assistant = useBoardAssistant(selectedCompany?.id, selectedCompany?.issuePrefix);
  return (
    <aside className="zhimai-sidebar w-full h-full min-h-0 border-r border-border bg-background flex flex-col">
      <SidebarBrand />
      <div className="text-sm font-medium truncate px-6 py-3">{selectedCompany?.name}</div>
      <nav className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 py-2">
        <button
          onClick={() => openNewIssue()}
          className="zhimai-sidebar-row mx-2 flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm font-medium text-foreground hover:bg-sidebar-accent"
        >
          <SquarePen className="size-4" />
          {uiText("New task")}
        </button>
        <SidebarNavItem to="/search" label="Search" icon={Search} />
        {menu.map(group => (
          <section key={group.title} aria-label={uiText(group.title)} className="mt-3">
            <h2 className="px-4 py-1 text-xs font-semibold text-muted-foreground">{uiText(group.title)}</h2>
            {group.items.map(item => {
              if (item.icon === "assistant") {
                return assistant?.accountKey ? (
                  <SidebarNavItem
                    key={item.route}
                    to="/assistant"
                    label={uiText(item.label)}
                    active={menuActive(item.route, locationState.pathname, locationState.search)}
                    iconNode={<img className="size-4" alt="" src="/favicon.svg?v=xingyao2" draggable={false} />}
                  />
                ) : null;
              }
              if (item.icon === "model" && selectedCompany?.id) {
                return <OrganizationModelMenu key={selectedCompany.id} companyId={selectedCompany.id} />;
              }
              return item.route === "/organization" ? (
              <a key={item.route} href={item.route} className="zhimai-sidebar-row flex items-center gap-2.5 mx-2 rounded-lg px-2 py-1.5 text-sm"><Building2 className="size-4" />{uiText(item.label)}</a>
            ) : (
              <SidebarNavItem key={item.route} to={item.route} label={uiText(item.label)} icon={icons[item.icon as keyof typeof icons]} end={item.route === "/activity"} active={menuActive(item.route,locationState.pathname,locationState.search)} />
              );
            })}
            {group.title === "AI 能力" && (import.meta.env.VITE_ZHIMAI_STUDIO_ORIGIN === "https://ontology.humguard.com" || window.location.hostname === "org.humguard.com") && (
              <a href="https://ontology.humguard.com" className="zhimai-sidebar-row flex items-center gap-2.5 mx-2 rounded-lg px-2 py-1.5 text-sm"><Boxes className="size-4" />{uiText("本体工作台")}</a>
            )}
          </section>
        ))}
      </nav>
      <div className="px-3">
        <LanguagePicker />
      </div>
      <div className="flex items-center justify-between border-t border-border px-6 py-4 text-sm">
        <button
          className="text-muted-foreground hover:text-foreground"
          onClick={async () => {
            try {
              const response = await fetch("/api/logout", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: "{}", redirect: "error",
              });
              if (response.ok) return location.replace("/");
            } catch { /* keep the page open on a network failure */ }
            window.alert("无法确认退出，请重试。");
          }}
        >退出登录</button>
      </div>
    </aside>
  );
}

// Isolate styles shared with the native desktop inside the existing Paperclip router.
export function ManagedCollaboration(props: {
  inlineEmployee?: boolean;
  embedded?: boolean;
  companyId: string;
  onChanged: () => void;
  taskId?: string | null;
  groupView: boolean;
  assistantRequested?: boolean;
  edit: string | null;
  start: string | null;
}) {
  const [root, attach] = useState<ShadowRoot | null>(null);
  const [host, mount] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (host) attach(host.shadowRoot ?? host.attachShadow({ mode: "open" }));
  }, [host]);
  return (
    <div ref={mount} style={{ containerType: "inline-size" }} className="min-w-0 w-full">
      {root &&
        createPortal(
          <>
            <style>{css.replaceAll(":root", ":host")}</style>
            <Workspace
              {...props}
              rehearsal={rehearsalBoard(props.companyId)}
              employeeNav={
                props.inlineEmployee
                  ? [
                      ["tasks", "我的任务", ClipboardList],
                      ["todo", "待我处理", Inbox],
                      ["groups", "神经节", Workflow],
                      ["units", "神经元", Bot],
                      ["knowledge", "验收记录", BadgeCheck],
                    ]
                  : undefined
              }
              Editor={props.inlineEmployee ? undefined : GanglionEditor}
            />
          </>,
          root,
        )}
    </div>
  );
}
