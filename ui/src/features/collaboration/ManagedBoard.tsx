import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bot,
  Building2,
  History,
  PanelsTopLeft,
  Workflow,
  ClipboardList,
  Inbox,
  BadgeCheck,
} from "lucide-react";
import { SidebarNavItem } from "../../components/SidebarNavItem";
import { SidebarBrand } from "../../components/ZhimaiBrand";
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
  return (
    <aside className="zhimai-sidebar w-full h-full min-h-0 border-r border-border bg-background flex flex-col">
      <SidebarBrand />
      <div className="text-sm font-medium truncate px-6 py-3">
        {selectedCompany?.name}
      </div>
      <nav className="flex flex-1 flex-col gap-1 px-3 py-2">
        <SidebarNavItem to="/business-flows" label="业务流程" icon={Workflow} />
        <SidebarNavItem to="/dashboard" label="工作总览" icon={PanelsTopLeft} />
        <SidebarNavItem to="/agents" label="AI 神经元" icon={Bot} />
        <SidebarNavItem to="/activity" label="活动记录" icon={History} />
      </nav>
      <a
        className="flex items-center gap-2 border-t border-border px-6 py-4 text-sm"
        href="/organization"
      >
        <Building2 className="size-4" />
        组织管理
      </a>
    </aside>
  );
}

// Isolate styles shared with the native desktop inside the existing Paperclip router.
export function ManagedCollaboration(props: {
  inlineEmployee?: boolean;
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
    <div
      ref={mount}
      style={{ containerType: "inline-size" }}
      className="min-w-0 w-full"
    >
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
