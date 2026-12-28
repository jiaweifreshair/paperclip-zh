import { afterEach, describe, expect, it, vi } from "vitest";
import { trackPendingWrite } from "../lib/reload-safety";
import { currentLanguage, initializeLanguage, requestLanguage, uiText } from "./workbench";

function browser(initial: string | null = null) {
  let value = initial;
  const fake = {
    localStorage: {
      getItem: () => value,
      setItem: (_key: string, next: string) => { value = next; },
    },
    alert: vi.fn(),
    confirm: vi.fn(() => true),
    location: { reload: vi.fn(), pathname: "/", search: "" },
  };
  vi.stubGlobal("window", fake);
  vi.stubGlobal("document", { documentElement: { lang: "" } });
  return fake;
}

afterEach(() => {
  browser("en");
  initializeLanguage();
  vi.unstubAllGlobals();
});

describe("workbench language", () => {
  it("seeds the employee page from Nuphos without changing the web preference", () => {
    const view = browser();
    view.location.search = "?tab=collaboration&taskLocale=en";
    expect(initializeLanguage()).toBe("zh-CN");
    view.location.pathname = "/HHL/business-flows";
    expect(initializeLanguage()).toBe("en");
    expect(view.localStorage.getItem()).toBeNull();
    view.location.search = "?tab=sources&taskLocale=en";
    expect(initializeLanguage()).toBe("zh-CN");
    view.location.search = "?tab=collaboration&taskLocale=constructor";
    expect(initializeLanguage()).toBe("zh-CN");
    const web = browser("zh-CN");
    web.location.pathname = "/HHL/business-flows";
    web.location.search = "?tab=collaboration&taskLocale=en";
    expect(initializeLanguage()).toBe("zh-CN");
  });

  it("starts in Chinese and falls back to the literal, even for special property names", () => {
    browser();
    expect(initializeLanguage()).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(uiText("Agent")).toBe("AI神经元");
    expect(uiText("Agents")).toBe("AI神经元");
    expect(uiText("Create your first agent")).toBe("创建第一个 AI神经元");
    expect(uiText("Untranslated")).toBe("Untranslated");
    expect(uiText("constructor")).toBe("constructor");
  });

  it("localizes runtime controls in both directions without rewriting user values", () => {
    browser("zh-CN");
    initializeLanguage();
    expect(uiText("Check that your runtime and model can respond.")).toBe("检查运行环境和模型能否正常响应。");
    expect(uiText("任务执行配置")).toBe("任务执行配置");
    browser("en");
    initializeLanguage();
    expect(uiText("任务执行配置")).toBe("Task execution");
    expect(uiText("已独立配置")).toBe("Custom configuration");
    expect(uiText("运营总助")).toBe("运营总助");
  });

  it("restores a choice and can switch both ways", () => {
    const page = browser("en");
    expect(initializeLanguage()).toBe("en");
    expect(uiText("New task")).toBe("New task");
    requestLanguage("zh-CN");
    expect(page.location.reload).toHaveBeenCalledOnce();
    expect(initializeLanguage()).toBe("zh-CN");
    expect(uiText("New task")).toBe("新建任务");
    requestLanguage("en");
    expect(initializeLanguage()).toBe("en");
  });

  it("keeps the current page on cancellation, pending writes or invalid input", () => {
    const page = browser("__proto__");
    initializeLanguage();
    requestLanguage("unknown");
    const done = trackPendingWrite();
    try { requestLanguage("en"); } finally { done(); }
    expect(page.alert).toHaveBeenCalledOnce();
    expect(page.confirm).not.toHaveBeenCalled();
    page.confirm.mockReturnValue(false);
    requestLanguage("en");
    expect(currentLanguage()).toBe("zh-CN");
    expect(page.location.reload).not.toHaveBeenCalled();
  });

  it("handles unavailable storage without a reload loop", () => {
    const page = browser();
    Object.defineProperty(page, "localStorage", { get() { throw Error("denied"); } });
    expect(initializeLanguage()).toBe("zh-CN");
    requestLanguage("en");
    expect(page.alert).toHaveBeenCalledOnce();
    expect(page.location.reload).not.toHaveBeenCalled();
  });
});
