import {
  Calculator, ChartNoAxesCombined, Clapperboard, Compass, Headset,
  Radio, ShieldCheck, ShoppingBag, Truck,
} from "lucide-react";
import { useState, useSyncExternalStore, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import ops from "./zhimai-crew/ip/ops.svg?no-inline";
import risk from "./zhimai-crew/ip/risk.svg?no-inline";
import finance from "./zhimai-crew/ip/finance.svg?no-inline";
import product from "./zhimai-crew/ip/product.svg?no-inline";
import creative from "./zhimai-crew/ip/creative.svg?no-inline";
import live from "./zhimai-crew/ip/live.svg?no-inline";
import mediaArt from "./zhimai-crew/ip/media.svg?no-inline";
import care from "./zhimai-crew/ip/care.svg?no-inline";
import logistics from "./zhimai-crew/ip/logistics.svg?no-inline";
import "./zhimai-crew/portrait.css";

// The published position is stable across changes of incumbent and display name.
const portraits = {
  ops:       { art: ops,       badge: Compass },
  risk:      { art: risk,      badge: ShieldCheck },
  finance:   { art: finance,   badge: Calculator },
  product:   { art: product,   badge: ShoppingBag },
  creative:  { art: creative,  badge: Clapperboard },
  live:      { art: live,      badge: Radio },
  media:     { art: mediaArt,  badge: ChartNoAxesCombined },
  care:      { art: care,      badge: Headset },
  logistics: { art: logistics, badge: Truck },
};

export function hasZhimaiPortrait(role: string): role is keyof typeof portraits {
  return Object.hasOwn(portraits, role);
}

// CSS on the board cannot pause a separate SVG document. Subscribe once per
// page so every visible portrait, including the sidebar, selects #still.
const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;
let media: MediaQueryList | undefined;
let savedPause: boolean | undefined;

function motionMedia() {
  return media ??= window.matchMedia?.("(prefers-reduced-motion: reduce)");
}

function notify() {
  for (const listener of listeners) listener();
}

function motionPaused() {
  if (typeof document === "undefined") return true;
  if (motionMedia()?.matches) return true;
  const value = document.documentElement.dataset.crewMotion;
  if (value) return value === "off";
  // Deep links can load before the dashboard mounts.
  try { savedPause ??= localStorage.getItem("zhimai.crew.motion") === "off"; }
  catch { savedPause = false; }
  return savedPause;
}

function subscribeMotion(listener: () => void) {
  if (!listeners.size) {
    observer = new MutationObserver(notify);
    observer.observe(document.documentElement, { attributeFilter: ["data-crew-motion"] });
    motionMedia()?.addEventListener?.("change", notify);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      observer?.disconnect();
      media?.removeEventListener?.("change", notify);
      observer = undefined;
      media = undefined;
      savedPause = undefined;
    }
  };
}

type PortraitProps = {
  role: string;
  size?: number;
  working?: boolean;
  waiting?: boolean;
  motion?: "auto" | "still";
  muted?: boolean;
  label?: string;
  className?: string;
};

export function ZhimaiPortrait({
  role, size = 64, working, waiting, motion = "auto", muted, label, className,
}: PortraitProps) {
  const [failed, setFailed] = useState<string>();
  const paused = useSyncExternalStore(subscribeMotion, motionPaused, () => true);
  if (!hasZhimaiPortrait(role)) return null;
  const { art, badge: Badge } = portraits[role];
  const still = paused || motion === "still";
  const pose = still ? "still" : working ? "work" : waiting ? "wait" : "idle";
  // Chromium shares a decoded SVG across fragment-only URLs. Keep separate
  // cache keys so a still or historical instance cannot change the live pose.
  const src = art + (art.includes("?") ? "&" : "?") + "pose=" + pose + "#" + pose;

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-slot="zhimai-portrait"
      data-seat={role}
      data-activity={working ? "working" : waiting ? "waiting" : "idle"}
      data-motion={still ? "still" : "auto"}
      data-muted={muted || undefined}
      className={cn("zm-portrait inline-grid size-(--zm-portrait-size) shrink-0 place-items-center align-middle", className)}
      style={{ "--zm-portrait-size": size + "px" } as CSSProperties}
    >
      <span className="zm-portrait-frame">
        {failed === art ? (
          <span className="zm-portrait-badge" aria-hidden>
            <Badge className="size-full" strokeWidth={2.3} />
          </span>
        ) : (
          <img
            className="zm-portrait-art"
            src={src}
            draggable={false}
            alt=""
            decoding="async"
            onError={() => setFailed(art)}
          />
        )}
      </span>
    </span>
  );
}
