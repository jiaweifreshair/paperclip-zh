const description = "你下达目标，神经节负责人按目标和 SOP 自主调度 AI神经元。你收到通知后验收成果。";

/** The product identity is separate from the user's switchable workspace. */
export function ZhimaiBrand({ sidebar = false }: { sidebar?: boolean }) {
  return (
    <span
      className="inline-flex w-fit shrink-0 items-center gap-2 whitespace-nowrap text-foreground"
      lang="zh-CN"
      role="img"
      aria-label="智脉 · AI神经组织"
      aria-description={description}
      title={description}
    >
      <img src="/favicon.svg?v=starray" className={sidebar ? "size-7.5" : "size-6.5"} alt="" draggable={false} />
      <span className="inline-flex items-end gap-1.5 leading-none">
        <span className="text-xl leading-none font-bold tracking-tight">智脉</span>
        <span className="text-xs leading-none font-medium text-muted-foreground">AI神经组织</span>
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
