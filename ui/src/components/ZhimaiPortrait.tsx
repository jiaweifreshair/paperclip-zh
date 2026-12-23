import {
  Calculator, ChartNoAxesCombined, Clapperboard, Compass, Headset,
  Radio, ShieldCheck, ShoppingBag, Truck,
} from "lucide-react";
import { useState, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import analyst from "./zhimai-crew/analyst.webp";
import auditor from "./zhimai-crew/auditor.webp";
import captain from "./zhimai-crew/captain.webp";
import creative from "./zhimai-crew/creative.webp";
import "./zhimai-crew/portrait.css";

// The desktop sheets each contain three square frames. Keep the role, not a
// person's name or private Bot ID, as the key when a position changes hands.
const portraits = {
  ops:       { art: captain,  badge: Compass },
  risk:      { art: analyst,  badge: ShieldCheck },
  finance:   { art: auditor,  badge: Calculator },
  product:   { art: captain,  badge: ShoppingBag },
  creative:  { art: creative, badge: Clapperboard },
  live:      { art: captain,  badge: Radio },
  media:     { art: analyst,  badge: ChartNoAxesCombined },
  care:      { art: captain,  badge: Headset },
  logistics: { art: auditor,  badge: Truck },
};

export function hasZhimaiPortrait(role: string): role is keyof typeof portraits {
  return Object.hasOwn(portraits, role);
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
  if (!hasZhimaiPortrait(role)) return null;
  const { art, badge: Badge } = portraits[role];

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-slot="zhimai-portrait"
      data-seat={role}
      data-activity={working ? "working" : waiting ? "waiting" : "idle"}
      data-motion={motion}
      data-muted={muted || undefined}
      className={cn("zm-portrait inline-grid size-(--zm-portrait-size) shrink-0 place-items-center align-middle", className)}
      style={{ "--zm-portrait-size": size + "px" } as CSSProperties}
    >
      <span className="zm-portrait-frame" data-fallback={failed === art || undefined}>
        {failed !== art && (
          <span className="zm-portrait-cutout">
            <img
              className="zm-portrait-strip"
              src={art}
              draggable={false}
              alt=""
              decoding="async"
              onError={() => setFailed(art)}
            />
          </span>
        )}
        <span className="zm-portrait-badge" aria-hidden>
          <Badge className="size-full" strokeWidth={2.3} />
        </span>
      </span>
    </span>
  );
}
