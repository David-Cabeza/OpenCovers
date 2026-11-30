import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import { nearestFree, type NightSlot } from "@/lib/service-night";

/**
 * An unavailable time slot. It stays muted but is clickable: a click opens a popover that asks
 * the API why the time cannot be booked and offers the nearest free times.
 */
export function SlotExplanation({
  venueId,
  slot,
  night,
  partySize,
  onPickNearest,
}: {
  venueId: string;
  slot: NightSlot;
  /** Every slot of the night on screen. */
  night: NightSlot[];
  partySize: number;
  onPickNearest: (slot: NightSlot) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { date, time } = slot;
  const why = t(slot.nextDay ? "availability.whyNextDay" : "availability.why", { time });
  const { data, isPending, isError } = useQuery({
    queryKey: ["availability-explain", venueId, date, time, partySize],
    queryFn: () => api.explainAvailability(venueId, date, time, partySize),
    enabled: open,
    staleTime: 15_000,
    retry: false,
  });
  // The API's nearest times are of the date asked about. After midnight that date's own times are the next
  // night's, so the free times of the night on screen are offered instead.
  const nearest: NightSlot[] = slot.nextDay
    ? nearestFree(slot, night)
    : (data?.nearest ?? []).map((t) => ({ time: t, date, nextDay: false, available: true }));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* An anchor, not a trigger: the controlled state alone decides when it opens. */}
      <PopoverAnchor asChild>
        <Button
          type="button"
          variant="outline"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          aria-label={slot.nextDay ? t("availability.nextDayTime", { time }) : undefined}
          className="h-10 gap-0.5 px-1 border-transparent bg-muted/60 tabular-nums text-muted-foreground line-through"
        >
          <SlotTime slot={slot} />
        </Button>
      </PopoverAnchor>
      <PopoverContent aria-label={why} className="space-y-2">
        <p className="text-sm font-medium">{why}</p>
        {isPending ? (
          <Loading className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </Loading>
        ) : isError ? (
          <p className="text-sm text-destructive">{t("availability.explainFailed")}</p>
        ) : (
          <>
            <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
              {data.reasons.map((r, i) => (
                <li key={`${r.code}-${i}`}>{r.message}</li>
              ))}
            </ul>
            {nearest.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <p className="text-xs font-medium text-muted-foreground">{t("availability.nearest")}</p>
                <div className="flex flex-wrap gap-1.5">
                  {nearest.map((other) => (
                    <Button
                      key={`${other.date} ${other.time}`}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="gap-0.5 tabular-nums"
                      aria-label={other.nextDay ? t("availability.nextDayTime", { time: other.time }) : undefined}
                      onClick={() => {
                        setOpen(false);
                        onPickNearest(other);
                      }}
                    >
                      <SlotTime slot={other} />
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** A time of the grid, marked when it is after midnight. The button around it says "next day" aloud. */
export function SlotTime({ slot }: { slot: Pick<NightSlot, "time" | "nextDay"> }) {
  return (
    <>
      {slot.time}
      {slot.nextDay && (
        <sup aria-hidden="true" className="inline-block text-[0.65rem]">
          +1
        </sup>
      )}
    </>
  );
}
