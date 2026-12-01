import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { shiftIso } from "@/lib/date";
import { liveQuery } from "@/lib/refresh";

/** How far back the app looks for reservations nobody closed. */
export const UNCLOSED_NIGHTS = 30;

export const isOpen = (status: string) => status === "booked" || status === "seated";

/**
 * The booked and seated reservations of the nights before `tonight`. The search has no page or limit, so the list is
 * whole. Its key sits under `agenda`, so every write that refreshes or patches the agenda does the same here.
 */
export function useUnclosedReservations(venueId: string, enabled: boolean, tonight: string) {
  const query = useQuery({
    queryKey: ["agenda", venueId, "unclosed", tonight],
    queryFn: () =>
      api.searchReservations(venueId, shiftIso(tonight, -UNCLOSED_NIGHTS), tonight, ["booked", "seated"]),
    enabled,
    ...liveQuery,
  });
  // A write patches the cached row with its new status before the next read drops it.
  const reservations = (query.data?.reservations ?? []).filter((r) => isOpen(r.status));
  return { reservations, data: query.data, dataUpdatedAt: query.dataUpdatedAt, isError: query.isError, isPaused: query.isPaused };
}
