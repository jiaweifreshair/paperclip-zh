import { hasPendingWrites } from "../lib/reload-safety";
import { catalogs, languages, type Language } from "./workbench/catalogs";

export { languages };
const storageKey = "paperclip.workbench.language";
let language: Language = "en";

export function currentLanguage() {
  return language;
}

// A presentation hint only. OrganizationAccess still verifies the employee
// session before rendering the embedded task panel.
export function taskPanelLanguage(): Language | null {
  if (typeof window === "undefined" || !window.location?.pathname?.endsWith("/business-flows")) return null;
  const query = new URLSearchParams(window.location.search);
  const value = query.get("taskLocale");
  return query.get("tab") === "collaboration" && (value === "zh-CN" || value === "en") ? value : null;
}

export function initializeLanguage() {
  let preference: string | null = null;
  try {
    preference = window.localStorage.getItem(storageKey);
  } catch {
    // Browser storage is optional, including on a first visit.
  }
  // Nuphos opens the employee page in fresh, temporary browser storage. Only
  // seed that view, without overwriting any saved web preference.
  preference ||= taskPanelLanguage();
  language = preference && Object.hasOwn(languages, preference) ? preference as Language : "zh-CN";
  relative = undefined;
  document.documentElement.lang = language;
  return language;
}

export function uiText(english: string): string {
  const catalog = catalogs[language];
  const value = Object.hasOwn(catalog, english) ? catalog[english] : english;
  // Translate product terminology only in catalog labels, never in names or task content.
  if (language === "zh-CN" && import.meta.env.MODE === "organization" && Object.hasOwn(catalog, english)) {
    return value.replace(/AI\s*神经元/g, "神经元");
  }
  return value;
}

export function requestLanguage(next: string) {
  if (!Object.hasOwn(languages, next) || next === language) return;
  if (hasPendingWrites()) {
    window.alert(uiText("Please wait until changes are saved."));
    return;
  }
  // Module-level labels and cached menus must be recomputed together.
  if (!window.confirm(uiText("Changing language reloads this page. Save your drafts first. Continue?"))) return;
  try {
    window.localStorage.setItem(storageKey, next);
  } catch {
    window.alert(uiText("Could not save your language. Allow site storage and try again."));
    return;
  }
  window.location.reload();
}

export function displayLocale() {
  return language === "en" ? "en-US" : language;
}

let relative: Intl.RelativeTimeFormat | undefined;
export function ago(n: number, unit: Intl.RelativeTimeFormatUnit, english: string): string {
  if (language === "en" || !Number.isFinite(n)) return english;
  relative ??= new Intl.RelativeTimeFormat(displayLocale());
  return relative.format(-n, unit);
}
