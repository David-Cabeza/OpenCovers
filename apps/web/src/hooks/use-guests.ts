import { skipToken, useInfiniteQuery, useQueries, useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { isApiError } from "@/lib/error-message";
import type { GuestSearch } from "@/lib/guest-search";
import { liveQuery } from "@/lib/refresh";
import { refreshBookings } from "@/lib/reservation-cache";

// Guest data stays in memory only while a screen shows it.
const TRANSIENT = { gcTime: 0, staleTime: 0 } as const;

const isGone = (err: unknown) => isApiError(err, "guest_not_found");

/** After a merge or its undo, or a refused one: the lists, the records named, and the screens that show bookings. */
export function refreshGuests(queryClient: QueryClient, venueId: string, ...guestIds: string[]) {
  void queryClient.invalidateQueries({ queryKey: ["guests", venueId] });
  for (const id of guestIds) void queryClient.invalidateQueries({ queryKey: ["guest", venueId, id] });
  refreshBookings(queryClient, venueId);
}

export function useGuestList(venueId: string, search: GuestSearch) {
  return useInfiniteQuery({
    queryKey: ["guests", venueId, search],
    queryFn: ({ pageParam }) => api.listGuests(venueId, { ...search, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    ...TRANSIENT,
    // No timer: rows that move on their own under a finger open the wrong record.
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
}

/** A record that answers `guest_not_found` was erased or merged away, so the lists that still name it are read again. */
export function useGuestRecord(venueId: string, guestId: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["guest", venueId, guestId],
    queryFn:
      guestId === null
        ? skipToken
        : () =>
            api.guest(venueId, guestId).catch((err: unknown) => {
              if (isGone(err)) void queryClient.invalidateQueries({ queryKey: ["guests", venueId] });
              throw err;
            }),
    ...TRANSIENT,
    ...liveQuery,
    refetchInterval: (query: Query<any, any, any, any>) =>
      isGone(query.state.error) ? false : liveQuery.refetchInterval(query),
  });
}

/**
 * The bookings of a record, one read each, because the record gives only their ids and statuses. No timer: the record
 * is what asks again, and it says which bookings are still held and in what status.
 */
export function useGuestBookings(venueId: string, guestId: string, ids: string[]) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: ["guest", venueId, guestId, "booking", id],
      queryFn: () => api.getReservation(venueId, id),
      ...TRANSIENT,
      refetchOnWindowFocus: "always" as const,
      refetchOnReconnect: "always" as const,
    })),
  });
}
