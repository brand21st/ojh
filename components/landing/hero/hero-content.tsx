import { PackageCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { HeroBadge } from "./hero-badge";
import { HeroHeadline } from "./hero-headline";
import { HeroCTA } from "./hero-cta";

/** Total since launch, so it stays true as it grows. 17,600 when last counted, 24 December 2026. */
const PARCELS_BOOKED = "11,000+";

export function HeroContent({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-col space-y-6 sm:space-y-7", className)}>
      <HeroBadge />
      <HeroHeadline />
      <HeroCTA />
      <p className="flex items-center gap-3">
        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-2xl bg-brand/10 text-brand-dark">
          <PackageCheck className="size-5" aria-hidden="true" />
        </span>
        <span>
          <strong className="block text-2xl font-bold leading-tight tracking-tight text-ink">{PARCELS_BOOKED}</strong>{" "}
          <span className="block text-sm text-muted">India Post parcels booked with PostBus</span>
        </span>
      </p>
    </div>
  );
}
