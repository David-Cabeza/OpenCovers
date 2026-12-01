import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useVenueConfig } from "@/hooks/use-venue-config";
import { useVenues } from "@/hooks/use-venues";
import { clockIn, isoDateIn, nightIn } from "@/lib/date";

/** How often a screen left open asks the clock whether the day has changed. */
const CHECK_MS = 10_000;

/** How long a screen waits for the config before it shows what it can without it. */
const CONFIG_WAIT_MS = 4_000;

/** The engine's day change for a venue that never set one, assumed while the config cannot be read. */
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
  /**
   * The venue's day change could not be read, and `tonight` rests on the engine's default. Lists may show it, but
   * no write may work a date out from it: a typed time is not booked and a reservation is not moved.
   */
  assumed: boolean;
  /** Reads the day change again. */
  retry: () => void;
  /** The night, the calendar date and the time of day at the venue, from one reading of the clock. */
  readNow: () => { night: string; date: string; time: string };
}

/**
 * Null while the venue's time zone and day-change time are on their way, so no screen flashes a guessed day. A config
 * that fails, or does not answer in time, does not keep the bookings and their allergies off the screen: the clock is
 * then `assumed`.
 */
export function useVenueClock(venueId: string): VenueClock | null {
  const venues = useVenues();
  const config = useVenueConfig(venueId, { watch: true });
  const queryClient = useQueryClient();
  const waiting = !config.data;
  const [lateFor, setLateFor] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLateFor(venueId), CONFIG_WAIT_MS);
    return () => {
      clearTimeout(timer);
      // Coming back to a venue waits for its config again.
      setLateFor(null);
    };
  }, [venueId, waiting]);
  // Counted, not `isError`: another attempt would otherwise take the screen back to loading.
  const assumed = waiting && (config.errorUpdateCount > 0 || lateFor === venueId);
  const dayChangeTime = venues.isPending
    ? undefined
    : config.data
      ? // An engine that sends no day change keeps calendar days.
        (config.data.dayChangeTime ?? "00:00")
      : assumed
        ? ENGINE_DEFAULT
        : undefined;
  const timezone = venues.data?.venues?.find((v) => v.id === venueId)?.timezone;
  const read = (dayChange: string) => {
    const at = new Date();
    return { night: nightIn(timezone, dayChange, at), date: isoDateIn(timezone, at), time: clockIn(timezone, at) };
  };
  const tonight = useSyncExternalStore(subscribe, () =>
    dayChangeTime === undefined ? null : read(dayChangeTime).night,
  );
  if (dayChangeTime === undefined || tonight === null) return null;
  return {
    tonight,
    dayChangeTime,
    assumed,
    // Cancelled first: with nothing read yet, asking again would only join a request that has had no answer.
    retry: () => void queryClient.cancelQueries({ queryKey: ["config", venueId] }).then(() => config.refetch()),
    readNow: () => read(dayChangeTime),
  };
}
