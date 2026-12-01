import { useT } from "@/i18n";
import type { Reservation } from "@/lib/api";
import { isNextDay } from "@/lib/night";

/** A time of a night, marked when it is after midnight. Alone, it says nothing of the mark aloud. */
export function SlotTime({ time, nextDay }: { time: string; nextDay: boolean }) {
  return (
    <>
      {time}
      {nextDay && (
        <sup aria-hidden="true" className="inline-block text-[0.65rem]">
          +1
        </sup>
      )}
    </>
  );
}

/** The same in running text, where "next day" has to be said too. */
export function NightTime({ time, nextDay }: { time: string; nextDay: boolean }) {
  const t = useT();
  return (
    <>
      <SlotTime time={time} nextDay={nextDay} />
      {nextDay && <span className="sr-only">, {t("dates.nextDay")}</span>}
    </>
  );
}

/** The time of a reservation row. The mark goes under it: the time column of a phone or a sheet has no room beside. */
export function BookingTime({ reservation }: { reservation: Reservation }) {
  const t = useT();
  return (
    <>
      {reservation.time}
      {isNextDay(reservation) && (
        <>
          <span aria-hidden="true" className="block text-xs leading-none text-muted-foreground">
            +1
          </span>
          <span className="sr-only">, {t("dates.nextDay")}</span>
        </>
      )}
    </>
  );
}
