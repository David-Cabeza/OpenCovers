import { useQuery } from "@tanstack/react-query";
import { isOpen } from "@/hooks/use-unclosed-reservations";
import { useVenueClock } from "@/hooks/use-venue-clock";
import { api, type Reservation } from "@/lib/api";
import { shiftIso } from "@/lib/date";

/** The furthest booking horizon a venue can set. One with no horizon can hold bookings beyond it. */
const NIGHTS_AHEAD = 1000;
/** The longest range one search takes (C101). */
const NIGHTS_PER_READ = 93;
const READS_AT_ONCE = 3;
/** A count takes 11 of the 120 searches a minute that the agenda also draws on, so one is used again this long. */
const REUSED_MS = 15_000;

const lastNightFrom = (tonight: string) => shiftIso(tonight, NIGHTS_AHEAD);

async function readUpcoming(venueId: string, tonight: string, signal: AbortSignal) {
  const end = shiftIso(lastNightFrom(tonight), 1);
  const starts: string[] = [];
  for (let start = tonight; start < end; start = shiftIso(start, NIGHTS_PER_READ)) starts.push(start);

  // By id: a booking moved to a later night between two reads comes in both.
  const found = new Map<string, Reservation>();
  for (let i = 0; i < starts.length; i += READS_AT_ONCE) {
    signal.throwIfAborted();
    const pages = await Promise.all(
      starts.slice(i, i + READS_AT_ONCE).map((start) => {
        const next = shiftIso(start, NIGHTS_PER_READ);
        return api.searchReservations(venueId, start, next < end ? next : end, ["booked", "seated"]);
      }),
    );
    for (const r of pages.flatMap((page) => page.reservations)) found.set(r.id, r);
  }
  return { reservations: [...found.values()] };
}

export type Upcoming =
  | { state: "counting" }
  | { state: "unknown"; retry: () => void }
  | { state: "known"; reservations: Reservation[]; lastNight: string };

/**
 * The booked and seated reservations from the night running to `lastNight`, by start. All the reads answer or the
 * result is `unknown`, never a part of them. Leaving stops the reads. Its key sits under `agenda`, so every write that
 * refreshes or patches the agenda does the same here.
 */
export function useUpcomingReservations(venueId: string): Upcoming {
  const clock = useVenueClock(venueId);
  const tonight = clock && !clock.assumed ? clock.tonight : null;
  const query = useQuery({
    queryKey: ["agenda", venueId, "upcoming", tonight],
    queryFn: ({ signal }) => readUpcoming(venueId, tonight as string, signal),
    enabled: tonight !== null,
    staleTime: REUSED_MS,
    gcTime: REUSED_MS,
    retry: false,
    refetchOnWindowFocus: true,
  });
  if (!clock || query.isFetching) return { state: "counting" };
  if (tonight === null) return { state: "unknown", retry: clock.retry };
  if (query.isError || query.isPaused || !query.data) return { state: "unknown", retry: () => void query.refetch() };
  // A write patches the cached row with its new status before the next read drops it.
  return { state: "known", reservations: query.data.reservations.filter((r) => isOpen(r.status)), lastNight: lastNightFrom(tonight) };
}
