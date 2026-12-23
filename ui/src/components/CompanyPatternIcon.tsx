import { useEffect, useState } from "react";
import { cn } from "../lib/utils";

interface CompanyPatternIconProps {
  companyName: string;
  logoUrl?: string | null;
  className?: string;
  logoFit?: "cover" | "contain";
}

export function CompanyPatternIcon({
  companyName,
  logoUrl,
  className,
  logoFit = "cover",
}: CompanyPatternIconProps) {
  const [imageError, setImageError] = useState(false);
  const logo = !imageError && logoUrl?.trim();
  useEffect(() => {
    setImageError(false);
  }, [logoUrl]);

  return (
    <div className={cn("relative size-11 overflow-hidden", className)}>
      {logo ? (
        <img
          src={logo}
          alt={`${companyName} logo`}
          onError={() => setImageError(true)}
          className={cn(
            "absolute inset-0 h-full w-full",
            logoFit === "contain" ? "object-contain" : "object-cover",
          )}
        />
      ) : (
        // Static version of the Zhimai desktop space avatar, including at 20px.
        <svg
          data-slot="organization-mark"
          aria-hidden="true"
          viewBox="0 0 48 48"
          className="block size-full bg-(--organization-mark-background) fill-(--organization-mark-ink)"
        >
          <rect x="10" y="10" width="12" height="12" rx="4" />
          <rect x="10" y="26" width="12" height="12" rx="4" />
          <rect x="26" y="26" width="12" height="12" rx="4" />
          <circle cx="32" cy="16" r="5.4" fill="var(--organization-mark-accent)" />
        </svg>
      )}
    </div>
  );
}
