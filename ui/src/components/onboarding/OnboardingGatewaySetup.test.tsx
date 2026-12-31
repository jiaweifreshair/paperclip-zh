// @vitest-environment jsdom

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiProviderSetup } from "../ai-connections/AiProviderSetup";
import {
  OnboardingGatewaySetup,
  ThirdPartyGatewaySetup,
} from "./OnboardingGatewaySetup";

vi.mock("../ai-connections/AiProviderSetup", () => ({
  AiProviderSetup: vi.fn(() => null),
}));

const binding = {
  provider: "openai",
  mode: "delegated",
  method: "api_key",
  connectionId: "connection",
  grantId: "grant",
} as const;

describe("onboarding gateway selection", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onComplete = vi.fn();
  const target = {
    companyId: "company",
    agentId: "setup",
    disabled: false,
    onComplete,
  };

  beforeEach(() => {
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function open(element: ReactElement) {
    act(() => root.render(element));
    act(() => container.querySelector("button")!.click());
    return vi.mocked(AiProviderSetup).mock.calls.at(-1)![0];
  }

  it.each([
    ["openai", "codex_local"],
    ["anthropic", "claude_local"],
  ] as const)("binds %s to its available adapter only", (provider, adapter) => {
    const form = open(
      <ThirdPartyGatewaySetup
        {...target}
        adapters={["claude_local", "opencode_local", "codex_local"]}
      />,
    );
    expect(form).toMatchObject({
      companyId: "company",
      agentId: "setup",
      initialProvider: "gateway",
      gatewayProtocols: ["responses", "messages"],
    });
    act(() => form.onComplete({ ...binding, provider }));
    expect(onComplete).toHaveBeenCalledWith({ ...binding, provider }, adapter);
  });

  it("limits a single adapter to its protocol and drops late saves after cancel", () => {
    const form = open(
      <ThirdPartyGatewaySetup {...target} adapters={["claude_local"]} />,
    );
    expect(form.gatewayProtocols).toEqual(["messages"]);
    act(() => form.onComplete(binding));
    act(() => form.onCancel());
    act(() => form.onComplete({ ...binding, provider: "anthropic" }));
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("does not start setup if unsupported or busy", () => {
    act(() =>
      root.render(
        <ThirdPartyGatewaySetup {...target} adapters={["opencode_local"]} />,
      ),
    );
    expect(container.querySelector("button")).toBeNull();
    act(() =>
      root.render(
        <ThirdPartyGatewaySetup
          {...target}
          adapters={["codex_local"]}
          disabled
        />,
      ),
    );
    const button = container.querySelector("button")!;
    expect(button.disabled).toBe(true);
    act(() => button.click());
    expect(AiProviderSetup).not.toHaveBeenCalled();
  });

  it("ignores the previous company's result when a different setup opens", () => {
    const form = open(
      <ThirdPartyGatewaySetup {...target} adapters={["codex_local"]} />,
    );
    const next = open(
      <ThirdPartyGatewaySetup
        {...target}
        companyId="another"
        adapters={["codex_local"]}
      />,
    );
    act(() => form.onComplete(binding));
    expect(onComplete).not.toHaveBeenCalled();
    act(() => next.onComplete(binding));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("keeps the advanced gateway entry locked to the selected adapter", () => {
    const form = open(
      <OnboardingGatewaySetup {...target} adapterType="codex_local" />,
    );
    expect(form.gatewayProtocols).toEqual(["responses"]);
  });
});
