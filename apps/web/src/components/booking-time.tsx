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

export function BookingTime({ reservation }: { reservation: Reservation }) {
  return <NightTime time={reservation.time} nextDay={isNextDay(reservation)} />;
}
