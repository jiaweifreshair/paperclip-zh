import { useQuery } from "@tanstack/react-query";
import { isUuidLike } from "@paperclipai/shared";
import { ChevronRight, Loader2, Network, RefreshCw } from "lucide-react";
import { api } from "../../api/client";
import { uiText } from "../../i18n/workbench";
import { Button } from "../ui/button";

type OrganizationChat = {
  companyId: string;
  agentId: string | null;
  provider?: string;
  model?: string;
};

// The server owns this connection. Its key and endpoint never enter the wizard
// and its permission to chat cannot be copied onto a new agent.
async function readOrganizationChat(companyId: string, signal: AbortSignal) {
  const chat = await api.post<OrganizationChat>(
    "/organization-model-chat",
    { companyId },
    { signal },
  );
  if (
    chat.companyId !== companyId ||
    (chat.agentId !== null && !isUuidLike(chat.agentId))
  ) {
    throw new Error("Invalid organization chat");
  }
  if (!chat.agentId) return null;
  return {
    agentId: chat.agentId,
    model: chat.model,
    provider:
      chat.provider?.toLowerCase() === "97api"
        ? "97API"
        : uiText("Organization model"),
  };
}

export function OrganizationModelButton({
  companyId,
  disabled,
  onOpen,
  onConfigure,
}: {
  companyId: string;
  disabled: boolean;
  onOpen: (agentId: string) => void;
  onConfigure?: (agentId: string) => void;
}) {
  const lookup = useQuery({
    queryKey: ["organization-model-chat", companyId],
    queryFn: ({ signal }) => readOrganizationChat(companyId, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const checking = lookup.isPending || lookup.isFetching;
  const chat = lookup.isSuccess && !checking ? lookup.data : null;
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        className="h-auto w-full justify-start gap-3 whitespace-normal py-3 text-left"
        disabled={disabled || checking}
        aria-busy={checking}
        onClick={() => (chat ? onOpen(chat.agentId) : void lookup.refetch())}
      >
        <Network aria-hidden />
        <span className="flex-1">{uiText("Third-party API Key")}</span>
        <span className="text-xs text-muted-foreground">
          {checking
            ? uiText("Checking…")
            : chat
              ? chat.provider + " · " + uiText("Open General chat")
              : uiText("Check again")}
        </span>
        {checking ? (
          <Loader2 aria-hidden className="animate-spin" />
        ) : chat ? (
          <ChevronRight aria-hidden />
        ) : (
          <RefreshCw aria-hidden />
        )}
      </Button>
      <p role="status" className="text-sm text-muted-foreground">
        {checking
          ? uiText("Checking your organization's model settings…")
          : chat
            ? onConfigure
              ? <>{uiText("Chat model")} · <span className="font-mono">{chat.model ?? chat.provider}</span></>
              : uiText("Use the organization's key in General chat. Your new agent stays in setup.")
            : lookup.isError
              ? uiText(
                  "Could not check the organization model. Check your sign-in and try again.",
                )
              : uiText(
                  "General chat is not configured. Ask an administrator to set it up or skip for now.",
                )}
      </p>
      {chat && onConfigure && (
        <div className="space-y-1 border-t pt-3">
          <Button type="button" variant="link" className="h-auto p-0" disabled={disabled}
            onClick={() => onConfigure(chat.agentId)}>
            {uiText("Configure the task model")}
          </Button>
          <p className="text-sm text-muted-foreground">
            {uiText("Task settings do not change the General chat model.")}
          </p>
        </div>
      )}
    </div>
  );
}
