import type { FloorTable, Reservation, Service, VenueConfig } from "@/lib/api";
import { minutesOf } from "@/lib/date";
import type { OnlineBooking } from "@/lib/online-booking";
import { blockedOn } from "@/lib/booking-policy";
import { refusesOutsideBookings } from "@/lib/venue-config";

const DAY = 24 * 60;

/** What a booking holds its tables for when the venue sets no turn times (`turnTimes` in the contract). */
const DEFAULT_TURN = 120;

export interface WebSales {
  tables: FloorTable[];
  /** The bookings of the night. */
  reservations: Reservation[];
  services: Service[];
  config: VenueConfig;
  online: OnlineBooking;
  now: { night: string; date: string; time: string };
}

const isoWeekday = (iso: string, plusDays: number) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + plusDays + 6) % 7) + 1;

function turnOf(config: VenueConfig, partySize: number): number {
  const rows = config.turnTimes ?? [];
  return (rows.find((row) => row.upTo >= partySize) ?? rows.at(-1))?.minutes ?? DEFAULT_TURN;
}

/**
 * The tables that the web leaves out for the rest of the night only because nobody has marked the party that ran over
 * (C159): with the table free, a guest could still book it online. It follows the rules of the public availability
 * (`applyChannel` and `timeReasons` in the API) and leaves a table out when in doubt, since the screen says it as a
 * fact. Minutes count from the midnight that starts the calendar day of the night.
 */
export function tablesOffTheWeb({ tables, reservations, services, config, online, now }: WebSales): FloorTable[] {
  const overdue = tables.filter((table) => table.occupied && table.overdueMinutes != null);
  if (overdue.length === 0 || !online.enabled || refusesOutsideBookings(config)) return [];
  if (blockedOn(config.blockedDates, now.night) || !(config.slotIntervalMinutes > 0)) return [];

  const minute = (date: string, time: string) =>
    ((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${now.night}T00:00:00Z`)) / 86_400_000) * DAY + minutesOf(time);
  const nightEnd = DAY + minutesOf(config.dayChangeTime ?? "00:00");
  const earliest = minute(now.date, now.time) + Math.max(config.leadTimeMinutes, online.leadTimeMinutes);

  // The night can take times of a service that opened the day before, or that opens after midnight.
  const open = [-1, 0, 1]
    .flatMap((day) =>
      services
        .filter((s) => online.services === null || online.services.includes(s.name))
        .filter((s) => [s.days, online.weekdays ?? s.days].every((days) => days.includes(isoWeekday(now.night, day))))
        .map((s) => {
          const [from, to] = [minutesOf(s.openStart), minutesOf(s.openEnd)];
          return {
            ...s,
            from: day * DAY + from,
            to: day * DAY + (to <= from ? to + DAY : to),
            smallest: Math.max(s.minPartySize ?? 1, online.minPartySize),
            largest: Math.min(s.maxPartySize ?? online.maxPartySize, online.maxPartySize),
          };
        }),
    )
    // Where two services overlap, the first to open rules the time.
    .sort((a, b) => a.openStart.localeCompare(b.openStart) || a.name.localeCompare(b.name));

  const starts = open.flatMap((service) => {
    const found: { at: number; service: (typeof open)[number] }[] = [];
    const last = Math.min(service.to - 1, service.to - config.lastSeatingOffsetMinutes, nightEnd - 1);
    for (let at = service.from; at <= last; at += config.slotIntervalMinutes) {
      if (at > earliest && open.find((s) => s.from <= at && at < s.to) === service) found.push({ at, service });
    }
    return found;
  });

  return overdue.filter((table) => {
    const waiting = reservations
      .filter((r) => r.status === "booked" && r.tables?.includes(table.id))
      .map((r) => ({ from: minute(r.date, r.time), to: minute(r.date, r.time) + turnOf(config, r.partySize) }));
    return starts.some(({ at, service }) => {
      for (let party = service.smallest; party <= Math.min(service.largest, table.seats); party++) {
        const until = at + turnOf(config, party);
        if (waiting.every((booking) => until <= booking.from || at >= booking.to)) return true;
      }
      return false;
    });
  });
}
