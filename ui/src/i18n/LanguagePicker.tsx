import { Languages } from "lucide-react";
import { currentLanguage, languages, requestLanguage, uiText } from "./workbench";

export function LanguagePicker() {
  return (
    <label className="flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-(length:--text-compact) font-medium text-foreground hover:bg-accent">
      <Languages aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span>{uiText("Language")}</span>
      <select
        className="ml-auto min-w-0 cursor-pointer rounded-sm bg-background px-1 text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={uiText("Language")}
        value={currentLanguage()}
        onChange={(event) => requestLanguage(event.currentTarget.value)}
      >
        {Object.entries(languages).map(([code, name]) => (
          <option key={code} value={code} lang={code}>{name}</option>
        ))}
      </select>
    </label>
  );
}
