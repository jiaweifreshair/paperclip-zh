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
} from "lucide-react";
import { SidebarNavItem } from "../../components/SidebarNavItem";
import { SidebarBrand } from "../../components/ZhimaiBrand";
import { LanguagePicker } from "@/i18n/LanguagePicker";
import { useDialogActions } from "@/context/DialogContext";
import { useCompany } from "../../context/CompanyContext";
import { Workspace } from "./Workspace.jsx";
import { GanglionEditor } from "./GanglionEditor";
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
        <SidebarNavItem to="/dashboard" label="工作总览" icon={PanelsTopLeft} />
        <SidebarNavItem to="/chats" label="Chat" icon={MessagesSquare} />
        <SidebarNavItem to="/issues" label="Tasks" icon={ListChecks} />
        <SidebarNavItem to="/inbox" label="Inbox" icon={Inbox} />
        <SidebarNavItem to="/business-flows" label="业务流程" icon={Workflow} />
        <SidebarNavItem to="/projects" label="Projects" icon={FolderOpen} />
        <SidebarNavItem to="/goals" label="Goals" icon={Target} />
        <SidebarNavItem to="/routines" label="Routines" icon={Repeat} />
        <SidebarNavItem to="/artifacts" label="Artifacts" icon={Package} />
        <div className="mx-3 my-1 border-t border-border" />
        <SidebarNavItem to="/agents" label="智能神经元" icon={Bot} />
        <SidebarNavItem to="/skills" label="Skills" icon={Boxes} />
        <SidebarNavItem to="/apps" label="Plugins" icon={Unplug} />
        <SidebarNavItem to="/activity" label="活动记录" icon={History} end />
        <SidebarNavItem to="/activity/costs" label="用量与成本" icon={Wallet} />
      </nav>
      <div className="px-3">
        <LanguagePicker />
      </div>
      <div className="flex items-center justify-between border-t border-border px-6 py-4 text-sm">
        <a className="flex items-center gap-2" href="/organization">
          <Building2 className="size-4" />
          组织管理
        </a>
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
