import { useState } from "react";
import { CalendarXIcon, MinusIcon, PlusIcon } from "lucide-react";
import { SlotTime } from "@/components/booking-time";
import { DayNav } from "@/components/day-nav";
import { EmptyState } from "@/components/empty-state";
import { LoadError } from "@/components/load-error";
import { canEditSetup, useNavigation } from "@/components/layout/navigation";
import { NightGate } from "@/components/night-gate";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useAvailability, type NightSlot } from "@/hooks/use-availability";
import { useDayLabel } from "@/hooks/use-day-label";
import type { VenueClock } from "@/hooks/use-venue-clock";
import { useT } from "@/i18n";
import { longDate, shiftIso } from "@/lib/date";
import { useDayParam } from "@/lib/day-param";
import { SlotExplanation } from "@/components/availability/slot-explanation";
import { NewReservationDialog } from "@/components/reservation/new-reservation-dialog";

export function AvailabilityView({ venueId }: { venueId: string }) {
  return <NightGate venueId={venueId}>{(clock) => <Availability venueId={venueId} clock={clock} />}</NightGate>;
}

function Availability({ venueId, clock }: { venueId: string; clock: VenueClock }) {
  const { tonight, dayChangeTime, assumed, retry } = clock;
  const t = useT();
  const nav = useNavigation();
  const [date, setDate] = useDayParam(tonight);
  const [partySize, setPartySize] = useState(2);
  // With the night it was picked on, which the dialog keeps when the day changes behind it.
  const [picked, setPicked] = useState<{ slot: NightSlot; night: string; assumed: boolean } | null>(null);
  // A slot picked on a night of an assumed day change is picked again on the real one.
  if (picked?.assumed && !assumed) setPicked(null);
  const grid = useAvailability(venueId, date, partySize, dayChangeTime);
  const label = useDayLabel(venueId, dayChangeTime);

  const services = grid.data ?? [];
  const night = services.flatMap(([, slots]) => slots);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("availability.title")}
        description={
          <>
            <span className="first-letter:uppercase">{label(date)}</span> · {t("availability.subtitle", { count: partySize })}
          </>
        }
        actions={
          <>
            <DayNav date={date} today={tonight} onChange={setDate} />
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon"
                aria-label={t("availability.fewerGuests")}
                disabled={partySize <= 1}
                onClick={() => setPartySize((n) => Math.max(1, n - 1))}
              >
                <MinusIcon />
              </Button>
              <Input
                type="number"
                min={1}
                value={partySize}
                onChange={(e) => setPartySize(Math.max(1, Math.floor(Number(e.target.value)) || 1))}
                className="w-16 text-center tabular-nums"
                aria-label={t("availability.partySize")}
              />
              <Button
                variant="outline"
                size="icon"
                aria-label={t("availability.moreGuests")}
                onClick={() => setPartySize((n) => n + 1)}
              >
                <PlusIcon />
              </Button>
            </div>
          </>
        }
      />

      {grid.isPending ? (
        <Loading><Skeleton className="h-64 w-full" /></Loading>
      ) : grid.isError && !grid.data ? (
        <LoadError
          what={t("availability.loadWhat")}
          error={grid.error}
          retrying={grid.isRefetching}
          onRetry={() => void grid.refetch()}
        />
      ) : services.length === 0 ? (
        <EmptyState
          icon={CalendarXIcon}
          title={t("availability.empty.title")}
          description={t("availability.empty.description")}
          action={
            nav && canEditSetup(nav.role) ? (
              <Button className="mt-2" onClick={() => nav.goTo("setup", "services")}>
                {t("availability.empty.action")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-6">
          {services.map(([service, slots]) => (
            <ServiceSlots
              key={service}
              service={service}
              venueId={venueId}
              date={date}
              dayChangeTime={dayChangeTime}
              partySize={partySize}
              slots={slots}
              night={night}
              onSelect={(slot) => setPicked({ slot, night: date, assumed })}
            />
          ))}
        </div>
      )}

      <NewReservationDialog
        venueId={venueId}
        dayChangeTime={dayChangeTime}
        night={picked?.night ?? date}
        date={picked?.slot.date ?? date}
        time={picked?.slot.time ?? ""}
        partySize={partySize}
        open={picked !== null}
        onOpenChange={(open) => !open && setPicked(null)}
        onRetryDayChange={assumed ? retry : undefined}
      />
    </div>
  );
}

function ServiceSlots({
  service,
  venueId,
  date,
  dayChangeTime,
  partySize,
  slots,
  night,
  onSelect,
}: {
  service: string;
  venueId: string;
  /** The night these slots are listed under. */
  date: string;
  dayChangeTime: string;
  partySize: number;
  slots: NightSlot[];
  /** Every slot of the date, whatever its service. */
  night: NightSlot[];
  onSelect: (slot: NightSlot) => void;
}) {
  const t = useT();
  const free = slots.filter((s) => s.available).length;
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 className="font-display text-lg first-letter:uppercase">{service}</h2>
        <span className="text-sm text-muted-foreground tabular-nums">
          {t("availability.freeOf", { free, total: slots.length })}
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-2 rounded-xl border bg-card p-4">
        {slots.map((slot) =>
          slot.available ? (
            <Button
              key={`${slot.date} ${slot.time}`}
              type="button"
              variant="outline"
              aria-label={slot.nextDay ? t("availability.nextDayTime", { time: slot.time }) : undefined}
              onClick={() => onSelect(slot)}
              className="h-10 coarse:h-11 gap-0.5 px-1 border-primary/30 tabular-nums text-primary hover:border-primary hover:bg-accent"
            >
              <SlotTime time={slot.time} nextDay={slot.nextDay} />
            </Button>
          ) : (
            <SlotExplanation
              key={`${slot.date} ${slot.time}`}
              venueId={venueId}
              dayChangeTime={dayChangeTime}
              slot={slot}
              night={night}
              partySize={partySize}
              onPickNearest={onSelect}
            />
          ),
        )}
      </div>
      {slots.some((s) => s.nextDay) && (
        <p className="px-1 text-sm text-muted-foreground">
          {t("availability.nextDayNote", { date: longDate(shiftIso(date, 1)) })}
        </p>
      )}
    </section>
  );
}
