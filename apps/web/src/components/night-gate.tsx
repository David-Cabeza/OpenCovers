import type { ReactNode } from "react";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useVenueClock, type VenueClock } from "@/hooks/use-venue-clock";

/** Draws a screen that shows a day once the venue's day is known. */
export function NightGate({ venueId, children }: { venueId: string; children: (clock: VenueClock) => ReactNode }) {
  const clock = useVenueClock(venueId);
  if (clock) return children(clock);
  return (
    <Loading className="space-y-4">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-64 w-full" />
    </Loading>
  );
}
