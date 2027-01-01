import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { clockIn } from "@/lib/date";

export function useVenues() {
  return useQuery({
    queryKey: ["venues"],
    queryFn: api.listVenues,
  });
}

/**
 * Reads the time zone of the venue from what is already loaded: another observer would ask again for a list that failed,
 * and send the screen it is in back to loading.
 */
export function useVenueZone(venueId: string) {
  const queryClient = useQueryClient();
  return () =>
    queryClient
      .getQueryData<Awaited<ReturnType<typeof api.listVenues>>>(["venues"])
      ?.venues.find((v) => v.id === venueId)?.timezone;
}

/** Reads the time of day at the venue, `HH:MM`, as its screens show it. */
export function useVenueTime(venueId: string) {
  const zone = useVenueZone(venueId);
  return (at: Date) => clockIn(zone(), at);
}
