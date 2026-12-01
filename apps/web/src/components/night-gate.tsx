import type { ReactNode } from "react";
import { DayChangeUnknown } from "@/components/day-change-unknown";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useVenueClock, type VenueClock } from "@/hooks/use-venue-clock";

/** Draws a screen that shows a day once the venue's day is known, or saying that it is assumed. */
export function NightGate({ venueId, children }: { venueId: string; children: (clock: VenueClock) => ReactNode }) {
  const clock = useVenueClock(venueId);
  if (clock) {
    return (
      <>
        {clock.assumed && <DayChangeUnknown onRetry={clock.retry} className="mb-4" />}
        {children(clock)}
      </>
    );
  }
  return (
    <Loading className="space-y-4">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-64 w-full" />
    </Loading>
  );
}
