import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useCompany } from "@/context/CompanyContext";
import { useParams } from "@/lib/router";
import { uiText } from "@/i18n/workbench";
import { Assistant } from "@/features/collaboration/Assistant";
import {
  boardAssistantRequest,
  useBoardAssistant,
} from "@/features/collaboration/BoardAssistantAccess";
import css from "@/features/collaboration/style.css?inline";

export default function PersonalAssistant() {
  const { selectedCompanyId } = useCompany();
  const { companyPrefix } = useParams<{ companyPrefix: string }>();
  const { setBreadcrumbs } = useBreadcrumbs();
  const gate = useBoardAssistant(selectedCompanyId ?? undefined, companyPrefix);
  const [host, mount] = useState<HTMLDivElement | null>(null);
  const [root, attach] = useState<ShadowRoot | null>(null);
  useEffect(() => {
    setBreadcrumbs([{ label: uiText("星鳐") }]);
  }, [setBreadcrumbs]);
  useEffect(() => {
    attach(
      host ? (host.shadowRoot ?? host.attachShadow({ mode: "open" })) : null,
    );
  }, [host]);

  if (!gate?.accountKey) {
    return (
      <div className="flex flex-wrap items-center gap-3 p-4 text-sm text-muted-foreground">
        <p role="status">
          {uiText(
            gate?.checking ? "正在核对组织身份…" : "当前账号暂时无法使用星鳐。",
          )}
        </p>
        {gate && !gate.checking && (
          <button className="underline" onClick={gate.verify}>
            {uiText("重新检查")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className="mx-auto w-full min-w-0 max-w-3xl space-y-4 py-4"
      hidden={gate.checking}
    >
      <h1 className="flex items-center gap-3 text-xl font-semibold">
        <img
          className="size-9"
          alt=""
          src="/favicon.svg?v=xingyao2"
          draggable={false}
        />
        {uiText("星鳐")}
        <span className="text-sm font-normal text-muted-foreground">
          {uiText("个人 AI 总助")}
        </span>
      </h1>
      <div ref={mount} className="w-full min-w-0">
        {root &&
          root.host === host &&
          createPortal(
            <>
              <style>{css.replaceAll(":root", ":host")}</style>
              <Assistant
                key={gate.accountKey}
                accountKey={gate.accountKey}
                request={(data) =>
                  boardAssistantRequest(gate.identity.companyId, {
                    ...data,
                    accountKey: gate.accountKey,
                  })
                }
                onExpired={gate.revoke}
                onUnavailable={gate.revoke}
              />
            </>,
            root,
          )}
      </div>
    </div>
  );
}
