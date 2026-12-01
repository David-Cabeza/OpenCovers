import { useQuery } from "@tanstack/react-query";
import type { VenueClock } from "@/hooks/use-venue-clock";
import { api } from "@/lib/api";
import { liveQuery } from "@/lib/refresh";

/**
 * The floor plan of a day at a time, kept current. `by` says what `day` is: a night, or a calendar date while the day
 * change is not known. `time: null` follows the venue's clock: every read asks for the minute it is then, and answers
 * it as `time` with the day it asked as `day`. The key stays the same, so the plan on screen is updated in place, and
 * kept if a read fails.
 */
export function useFloor(
  venueId: string,
  by: "night" | "date",
  day: string,
  time: string | null,
  readNow: VenueClock["readNow"],
) {
  return useQuery({
    queryKey: ["floor", venueId, by, day, time ?? "now"],
    queryFn: async () => {
      // Following, the day is read with the time: just past the day change, the old night with the new time would be
      // a day ago.
      const now = time === null ? readNow() : null;
      const at = now ? { day: now[by], time: now.time } : { day, time: time as string };
      return { ...(await api.getFloorPlan(venueId, by, at.day, at.time)), ...at };
    },
    ...liveQuery,
  });
}
