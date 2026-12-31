import { useEffect, useRef, useState, type ReactElement } from "react";
import { ChevronRight, Network } from "lucide-react";
import type { AiConnectionBinding } from "@paperclipai/shared";
import { uiText } from "@/i18n/workbench";
import { AiProviderSetup } from "../ai-connections/AiProviderSetup";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";

const gatewayOptions = [
  { adapter: "codex_local", protocol: "responses", provider: "openai" },
  { adapter: "claude_local", protocol: "messages", provider: "anthropic" },
] as const;
type GatewayOption = (typeof gatewayOptions)[number];
type GatewayBinding = Exclude<
  AiConnectionBinding,
  { mode: "responsible_user" }
>;
type GatewayTarget = {
  companyId: string;
  agentId?: string;
  environmentId?: string;
};

export function OnboardingGatewaySetup({
  adapterType,
  disabled,
  className,
  onComplete,
  ...target
}: GatewayTarget & {
  adapterType: GatewayOption["adapter"];
  disabled?: boolean;
  className?: string;
  onComplete: (binding: GatewayBinding) => void;
}) {
  return (
    <GatewayDialog
      {...target}
      options={gatewayOptions.filter(
        (option) => option.adapter === adapterType,
      )}
      onComplete={(binding) => onComplete(binding)}
    >
      <Button
        type="button"
        variant="ghost"
        className={className}
        disabled={disabled}
      >
        Use a custom gateway
      </Button>
    </GatewayDialog>
  );
}

export function ThirdPartyGatewaySetup({
  adapters,
  disabled,
  ...target
}: GatewayTarget & {
  adapters: string[];
  disabled: boolean;
  onComplete: (
    binding: GatewayBinding,
    adapterType: GatewayOption["adapter"],
  ) => void;
}) {
  const options = gatewayOptions.filter((option) =>
    adapters.includes(option.adapter),
  );
  if (!options.length) return null;
  const scope = JSON.stringify([
    target.companyId,
    target.agentId,
    target.environmentId,
    options.map((o) => o.adapter),
  ]);
  return (
    <GatewayDialog key={scope} {...target} options={options}>
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-12 w-full justify-start gap-3 whitespace-normal text-left"
        disabled={disabled}
      >
        <Network className="size-5" aria-hidden="true" />
        <span>{uiText("Third-party API Key")}</span>
        <span className="ml-auto text-right text-xs font-normal opacity-75">
          {uiText("Custom gateway")}
        </span>
        <ChevronRight aria-hidden="true" />
      </Button>
    </GatewayDialog>
  );
}

function GatewayDialog({
  companyId,
  agentId,
  environmentId,
  options,
  onComplete,
  children,
}: GatewayTarget & {
  options: GatewayOption[];
  onComplete: (
    binding: GatewayBinding,
    adapterType: GatewayOption["adapter"],
  ) => void;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  // A save may finish after cancellation, a different company, or a fresh dialog.
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const attempt = generation.current;
  function changeOpen(next: boolean) {
    if (!next) generation.current++;
    setOpen(next);
  }
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        className="max-h-(--sz-85vh) overflow-y-auto sm:max-w-2xl"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>Custom gateway connection</DialogTitle>
          <DialogDescription>
            Save the connection, then choose a model and test it with your
            agent.
          </DialogDescription>
        </DialogHeader>
        <AiProviderSetup
          companyId={companyId}
          agentId={agentId}
          environmentId={environmentId}
          initialProvider="gateway"
          hideProviderHeading
          gatewayProtocols={options.map((option) => option.protocol)}
          submitLabel="Save connection"
          onCancel={() => changeOpen(false)}
          onComplete={(binding) => {
            if (
              !open ||
              attempt !== generation.current ||
              binding.method !== "api_key"
            )
              return;
            const match = options.find(
              (option) => option.provider === binding.provider,
            );
            if (!match) return;
            changeOpen(false);
            onComplete(binding, match.adapter);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
