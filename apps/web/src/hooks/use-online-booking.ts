import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** `watch` as in `useVenueConfig`. */
export function useOnlineBooking(venueId: string | null, { watch = false }: { watch?: boolean } = {}) {
  return useQuery({
    queryKey: ["online-booking", venueId],
    queryFn: () => api.getOnlineBooking(venueId as string),
    enabled: Boolean(venueId),
    ...(watch ? { refetchInterval: 60_000, refetchOnWindowFocus: "always" as const } : {}),
  });
}
