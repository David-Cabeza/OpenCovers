import type { Availability, Service } from "@/lib/api";
import { shiftIso } from "@/lib/date";

/** A time of the availability grid, with the date a write or a read of that time takes. */
export interface NightSlot {
  time: string;
  date: string;
  nextDay: boolean;
  available: boolean;
}

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/**
 * The grid of a date holds the services that open that date, and answers times only. A service that crosses
 * midnight runs into the next date, while every write takes the calendar date: a time earlier than the
 * service's opening is on the next day.
 */
export function nightSlots(night: string, availability: Availability, services: Service[]): [string, NightSlot[]][] {
  return Object.entries(availability).map(([name, slots]) => {
    // The grid and the services are two reads: a service gone from the second is taken to open at its first time.
    const opens = minutesOf(services.find((s) => s.name === name)?.openStart ?? slots[0]?.time ?? "00:00");
    return [
      name,
      slots.map(({ time, available }) => {
        const nextDay = minutesOf(time) < opens;
        return { time, available, nextDay, date: nextDay ? shiftIso(night, 1) : night };
      }),
    ];
  });
}

/** Up to `count` free times of the night, nearest to `slot` first. */
export function nearestFree(slot: NightSlot, night: NightSlot[], count = 3): NightSlot[] {
  const at = (s: NightSlot) => minutesOf(s.time) + (s.nextDay ? 24 * 60 : 0);
  const free = new Map(night.filter((s) => s.available).map((s) => [at(s), s]));
  return [...free]
    .sort(([a], [b]) => Math.abs(a - at(slot)) - Math.abs(b - at(slot)) || a - b)
    .slice(0, count)
    .map(([, s]) => s);
}
