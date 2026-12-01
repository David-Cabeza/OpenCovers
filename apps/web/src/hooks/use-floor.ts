import { useQuery } from "@tanstack/react-query";
import type { VenueClock } from "@/hooks/use-venue-clock";
import { api } from "@/lib/api";
import { liveQuery } from "@/lib/refresh";

/**
 * The floor plan of a night at a time, kept current. `time: null` follows the venue's clock: every read asks for the
 * minute it is then, and answers it as `time`. The key stays the same, so the plan on screen is updated in place, and
 * kept if a read fails.
 */
export function useFloor(venueId: string, night: string, time: string | null, readNow: VenueClock["readNow"]) {
  return useQuery({
    queryKey: ["floor", venueId, night, time ?? "now"],
    queryFn: async () => {
      // Following, the night is read with the time: just past the day change, the old night with the new time would
      // be a day ago.
      const at = time === null ? readNow() : { night, time };
      return { ...(await api.getFloorPlan(venueId, at.night, at.time)), time: at.time };
    },
    ...liveQuery,
  });
}
