// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeLanguage } from "../../i18n/workbench";
import { OrganizationModelButton } from "./OrganizationModelButton";

const companyId = "323336aa-29ec-49b2-bf97-27eedc908669";
const agentId = "17a93591-3c94-4d03-ab8b-21904db89420";
const ready = { companyId, agentId, provider: "97api", model: "example" };

describe("organization model shortcut", () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  const onOpen = vi.fn();
  const request = vi.fn();
  const button = () => container.querySelector("button")!;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", request);
    initializeLanguage();
    client = new QueryClient();
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    client.clear();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  function render(id = companyId, disabled = false) {
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <OrganizationModelButton
            companyId={id}
            disabled={disabled}
            onOpen={onOpen}
          />
        </QueryClientProvider>,
      ),
    );
  }

  async function settle() {
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(button().getAttribute("aria-busy")).toBe("false");
    });
  }

  it("opens the registered chat only on click, without sending a key or creating a chat", async () => {
    request.mockResolvedValueOnce(Response.json(ready));
    render();
    expect(button().disabled).toBe(true);
    await settle();
    expect(button().textContent).toContain("第三方 API Key");
    expect(button().textContent).toContain("97API");
    expect(container.querySelector("input")).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();
    render(companyId, true);
    button().click();
    expect(onOpen).not.toHaveBeenCalled();
    render();
    button().click();
    expect(onOpen).toHaveBeenCalledWith(agentId);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "/api/organization-model-chat",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ companyId }),
      }),
    );
  });

  it.each([
    { companyId, agentId: null },
    { ...ready, companyId: "other" },
    { ...ready, agentId: "../settings" },
  ])(
    "checks again instead of opening an unavailable or invalid chat",
    async (data) => {
      request
        .mockResolvedValueOnce(Response.json(data))
        .mockResolvedValueOnce(Response.json(ready));
      render();
      await settle();
      expect(button().textContent).toContain("重新检查");
      act(() => button().click());
      await settle();
      expect(onOpen).not.toHaveBeenCalled();
      expect(button().textContent).toContain("97API");
    },
  );

  it("drops the previous company's destination when switching organizations", async () => {
    request
      .mockResolvedValueOnce(Response.json(ready))
      .mockRejectedValueOnce(new Error("offline"));
    render();
    await settle();
    render("other");
    expect(button().disabled).toBe(true);
    await settle();
    expect(container.textContent).not.toContain("97API");
    expect(container.textContent).toContain("暂时无法读取");
    expect(onOpen).not.toHaveBeenCalled();
  });
});
