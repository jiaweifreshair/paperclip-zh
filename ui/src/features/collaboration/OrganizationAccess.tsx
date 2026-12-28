import { useEffect, useState, type ReactNode } from "react";
import { BriefcaseBusiness, Workflow } from "lucide-react";
import { taskPanelLanguage } from "@/i18n/workbench";
import { ZhimaiBrand } from "../../components/ZhimaiBrand";
import { ManagedCollaboration, managed, rehearsalBoard } from "./ManagedBoard";

const trialId = "f0de733f-ffaa-413a-8556-f9c07a817c71";
const trialUrl = "http://127.0.0.1:46377/haohu/api/profile";
type Identity = {
  person: string;
  admin: boolean;
  companyId: string;
  prefix: string;
};

// Resolve the JeecgBoot identity before mounting any native administrator queries.
// The server independently authorizes every business operation.
export function OrganizationAccess({ children }: { children: ReactNode }) {
  const [identity, setIdentity] = useState<Identity>();
  const [error, setError] = useState("");
  const trial = rehearsalBoard(trialId);
  const enabled = managed || trial;
  const taskLocale = managed && !trial ? taskPanelLanguage() : null;
  const org = trial ? "http://127.0.0.1:46376/" : "/organization";
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let checking = false;
    async function refresh() {
      if (checking) return;
      checking = true;
      try {
        const response = await fetch(
          trial ? trialUrl : "/api/organization-profile",
          {
            method: "POST",
            credentials: "include",
            redirect: "error",
            cache: "no-store",
            signal: AbortSignal.timeout(10000),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(trial ? { companyId: trialId } : {}),
          },
        );
        const user = await response.json();
        if (!alive) return;
        if (
          !response.ok ||
          (trial
            ? user.companyId !== trialId || user.tenant !== 733
            : !user.companyId || !user.prefix) ||
          typeof user.admin !== "boolean" ||
          !user.person
        ) {
          setIdentity(undefined);
          setError("请登录组织账号，点击顶部的「智能协同」。");
          return;
        }
        const employeePath =
          "/" +
          encodeURIComponent(trial ? "CMP" : user.prefix) +
          "/business-flows?tab=collaboration" +
          (taskLocale ? "&taskLocale=" + taskLocale : "");
        if (!user.admin && location.pathname + location.search !== employeePath)
          history.replaceState(null, "", employeePath);
        setError("");
        setIdentity((previous) =>
          previous?.person === user.person &&
          previous?.admin === user.admin &&
          previous?.companyId === user.companyId
            ? previous
            : user,
        );
      } catch {
        if (alive) {
          setIdentity(undefined);
          setError("暂时无法连接组织服务，请检查服务后重试。");
        }
      } finally {
        checking = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled, trial, taskLocale]);
  if (!enabled || identity?.admin) return <>{children}</>;
  if (!identity)
    return (
      <main className="grid h-dvh place-items-center bg-background p-8">
        <section className="max-w-sm space-y-5">
          <ZhimaiBrand />
          <h1 className="text-xl font-medium">
            {trial ? "皓湖 · 业务流程" : "业务流程"}
          </h1>
          <p role="status" className="text-sm leading-6 text-muted-foreground">
            {error || "正在核对组织身份…"}
          </p>
          {error && (
            <div className="flex items-center gap-4 text-sm">
              <a
                href={org}
                className="rounded-lg bg-primary px-4 py-2 text-primary-foreground"
              >
                前往组织登录
              </a>
              <button onClick={() => location.reload()}>重新检查</button>
            </div>
          )}
        </section>
      </main>
    );
  return (
    <div className="h-dvh overflow-y-auto bg-background text-foreground">
      {!taskLocale && <header className="flex items-center gap-6 border-b px-6 py-4">
        <ZhimaiBrand />
        <span className="flex items-center gap-2 border-l pl-6 text-sm font-medium">
          <BriefcaseBusiness className="size-4" />
          业务流程
        </span>
      </header>}
      <main className="mx-auto max-w-6xl px-6 py-7">
        {!taskLocale && <h1 className="mb-5 flex items-center gap-2 text-xl font-semibold">
          <Workflow className="size-5" />
          人机协同
        </h1>}
        <ManagedCollaboration
          key={identity.companyId + ":" + identity.person}
          inlineEmployee
          embedded={!!taskLocale}
          companyId={identity.companyId}
          groupView={false}
          edit={null}
          start={null}
          onChanged={() => {}}
        />
      </main>
    </div>
  );
}
