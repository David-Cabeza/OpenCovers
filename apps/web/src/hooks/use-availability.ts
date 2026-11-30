import { useQuery } from "@tanstack/react-query";
import { api, type MoveRead } from "@/lib/api";

export function useAvailability(
  venueId: string | null,
  date: string,
  partySize: number,
  move?: MoveRead,
) {
  return useQuery({
    queryKey: ["availability", venueId, date, partySize, move?.reservationId, move?.zone],
    queryFn: () => api.availability(venueId as string, date, partySize, move),
    enabled: Boolean(venueId),
    // The times of a move are picked from at once, so none kept from before is ever shown. A refused read is not asked
    // again: it says the booking changed.
    ...(move ? { staleTime: 0, gcTime: 0, retry: false } : {}),
  });
}
