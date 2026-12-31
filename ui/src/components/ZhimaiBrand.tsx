import { uiText, currentLanguage } from "@/i18n/workbench";
const description = "分配任务，协调多个神经元，复核并验收成果。";

/** The product identity is separate from the user's switchable workspace. */
export function ZhimaiBrand({ sidebar = false }: { sidebar?: boolean }) {
  return (
    <span
      className="inline-flex w-fit shrink-0 items-center gap-2 whitespace-nowrap text-foreground"
      lang={currentLanguage()}
      role="img"
      aria-label="智脉 · 智能协同"
      aria-description={uiText(description)}
      title={uiText(description)}
    >
      <img src="/favicon.svg?v=xingyao2" className={sidebar ? "size-7.5" : "size-6.5"} alt="" draggable={false} />
      <span className="inline-flex items-end gap-1.5 leading-none">
        <span className="text-xl leading-none font-bold tracking-tight">智脉</span>
        <span className="text-xs leading-none font-medium text-muted-foreground">智能协同</span>
      </span>
    </span>
  );
}

export function SidebarBrand() {
  return (
    <div className="flex shrink-0 items-center px-5 pt-4">
      <ZhimaiBrand sidebar />
    </div>
  );
}
