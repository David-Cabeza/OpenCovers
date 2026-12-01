import { useSyncExternalStore } from "react";
import { useVenueConfig } from "@/hooks/use-venue-config";
import { useVenues } from "@/hooks/use-venues";
import { clockIn, nightIn } from "@/lib/date";

/** How often a screen left open asks the clock whether the day has changed. */
const CHECK_MS = 10_000;

/** The engine's day change for a venue that never set one, taken while the config cannot be read. */
const ENGINE_DEFAULT = "05:00";

function subscribe(onChange: () => void) {
  const timer = setInterval(onChange, CHECK_MS);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onChange);
  };
}

/** The venue's clock, and the only "today" the app has. */
export interface VenueClock {
  /** The service night running at the venue, which is what staff call today (C100). */
  tonight: string;
  /** `HH:MM`. A time before it belongs to the night before. `00:00` makes every night its calendar date. */
  dayChangeTime: string;
  /** The night and the time of day at the venue, from one reading of the clock. */
  readNow: () => { night: string; time: string };
}

/**
 * Null while the venue's time zone and day-change time are on their way, so no screen flashes a guessed day. A config
 * that cannot be read does not keep the bookings and their allergies off the screen.
 */
export function useVenueClock(venueId: string): VenueClock | null {
  const venues = useVenues();
  const config = useVenueConfig(venueId, { watch: true });
  const timezone = venues.data?.venues?.find((v) => v.id === venueId)?.timezone;
  const dayChangeTime = venues.isPending
    ? undefined
    : config.data
      ? // An engine that sends no day change keeps calendar days.
        (config.data.dayChangeTime ?? "00:00")
      : // Counted, not `isError`: another attempt would otherwise take the screen back to loading.
        config.errorUpdateCount > 0
        ? ENGINE_DEFAULT
        : undefined;
  const read = (dayChange: string) => {
    const at = new Date();
    return { night: nightIn(timezone, dayChange, at), time: clockIn(timezone, at) };
  };
  const tonight = useSyncExternalStore(subscribe, () =>
    dayChangeTime === undefined ? null : read(dayChangeTime).night,
  );
  if (dayChangeTime === undefined || tonight === null) return null;
  return { tonight, dayChangeTime, readNow: () => read(dayChangeTime) };
}
