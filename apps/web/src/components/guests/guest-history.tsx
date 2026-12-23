import type { UseQueryResult } from "@tanstack/react-query";
import { useRef } from "react";
import { flushSync } from "react-dom";
import { StatusBadge } from "@/components/agenda/status-badge";
import { NightTime } from "@/components/booking-time";
import { Button } from "@/components/ui/button";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/i18n";
import type { Reservation } from "@/lib/api";
import { mediumDate } from "@/lib/date";
import { isNextDay, nightOfReservation } from "@/lib/night";

export const HISTORY_PAGE = 10;

/** The bookings of a record, newest first. `bookings` are the reads of the ones shown so far. */
export function GuestHistory({
  held,
  bookings,
  onShowMore,
}: {
  held: { id: string; status: string }[];
  bookings: UseQueryResult<Reservation>[];
  onShowMore: () => void;
}) {
  const t = useT();
  const list = useRef<HTMLOListElement>(null);
  const more = () => {
    const shown = bookings.length;
    flushSync(onShowMore);
    // The button goes with the last page, and a focus left on the body would leave Escape deaf.
    (list.current?.children[shown] as HTMLElement | undefined)?.focus();
  };

  return (
    <section className="space-y-3">
      <h3 className="font-semibold">{t("guests.history.title")}</h3>
      {held.length === 0 && <p className="text-sm text-muted-foreground">{t("guests.history.empty")}</p>}
      <ol ref={list} className="space-y-2">
        {bookings.map((booking, i) => (
          <li
            key={held[i].id}
            tabIndex={-1}
            className="rounded-lg border bg-card px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {booking.data ? (
              <Booking reservation={booking.data} status={held[i].status} />
            ) : booking.isError ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
                {t("guests.history.loadFailed")}
                <Button type="button" variant="outline" size="sm" onClick={() => void booking.refetch()}>
                  {t("common.tryAgain")}
                </Button>
              </div>
            ) : (
              <Loading>
                <Skeleton className="h-6 w-full" />
              </Loading>
            )}
          </li>
        ))}
      </ol>
      {held.length > bookings.length && (
        <Button type="button" variant="outline" className="w-full" onClick={more}>
          {t("guests.history.more")}
        </Button>
      )}
    </section>
  );
}

// Allergies, diets and tags are not shown on this screen, so nothing but these fields is read from the booking.
function Booking({ reservation: r, status }: { reservation: Reservation; status: string }) {
  const t = useT();
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{mediumDate(nightOfReservation(r))}</span>
        <span className="tabular-nums">
          <NightTime time={r.time} nextDay={isNextDay(r)} />
        </span>
        <span>{t("common.partyOf", { count: r.partySize })}</span>
        <StatusBadge status={status} />
      </p>
      {r.commentary && (
        <p className="mt-1 text-sm break-words whitespace-pre-line text-muted-foreground">{r.commentary}</p>
      )}
    </>
  );
}
