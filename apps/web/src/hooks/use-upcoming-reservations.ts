import { useQuery } from "@tanstack/react-query";
import { isOpen } from "@/hooks/use-unclosed-reservations";
import { useVenueClock } from "@/hooks/use-venue-clock";
import { api, type Reservation } from "@/lib/api";
import { shiftIso } from "@/lib/date";

/** The furthest booking horizon a venue can set. One with no horizon can hold bookings beyond it. */
export const NIGHTS_AHEAD = 1000;
/** The longest range one search takes (C101). */
const NIGHTS_PER_READ = 93;
/** The search has a request limit that the agenda shares. */
const READS_AT_ONCE = 3;

async function readUpcoming(venueId: string, tonight: string, signal: AbortSignal) {
  const lastNight = shiftIso(tonight, NIGHTS_AHEAD);
  const end = shiftIso(lastNight, 1);
  const starts: string[] = [];
  for (let start = tonight; start < end; start = shiftIso(start, NIGHTS_PER_READ)) starts.push(start);

  // By id: a booking moved between two reads can come in both.
  const found = new Map<string, Reservation>();
  for (let i = 0; i < starts.length; i += READS_AT_ONCE) {
    signal.throwIfAborted();
    const pages = await Promise.all(
      starts.slice(i, i + READS_AT_ONCE).map((start) => {
        const next = shiftIso(start, NIGHTS_PER_READ);
        return api.searchReservations(venueId, start, next < end ? next : end, ["booked", "seated"]);
      }),
    );
    for (const r of pages.flatMap((page) => page.reservations)) if (isOpen(r.status)) found.set(r.id, r);
  }
  return { reservations: [...found.values()], lastNight };
}

export type Upcoming =
  | { state: "counting" }
  | { state: "unknown"; retry: () => void }
  | { state: "known"; reservations: Reservation[]; lastNight: string };

/**
 * The booked and seated reservations from the night running to `lastNight`, by start. All the reads answer or the
 * result is `unknown`, never a part of them. It reads again each time it mounts, and leaving stops the reads.
 */
export function useUpcomingReservations(venueId: string): Upcoming {
  const clock = useVenueClock(venueId);
  const tonight = clock && !clock.assumed ? clock.tonight : null;
  const query = useQuery({
    queryKey: ["upcoming", venueId, tonight],
    queryFn: ({ signal }) => readUpcoming(venueId, tonight as string, signal),
    enabled: tonight !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: "always",
  });
  if (!clock || query.isFetching) return { state: "counting" };
  if (clock.assumed) return { state: "unknown", retry: clock.retry };
  if (query.isError || query.isPaused || !query.data) return { state: "unknown", retry: () => void query.refetch() };
  return { state: "known", ...query.data };
}
