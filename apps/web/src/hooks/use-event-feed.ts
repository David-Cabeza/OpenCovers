import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useHandsOff } from "@/hooks/use-hands-off";
import { EVENTS_MS, followEvents, storedCursor } from "@/lib/event-feed";
import { HELPER } from "@/lib/query-client";
import { REFRESH_MS } from "@/lib/refresh";

/**
 * Asks the venue's event feed every few seconds and reads the agenda and the floor plan again only when something
 * happened. It adds to the timer of those screens (`liveQuery`), which stays: the feed says nothing of tables, hours or
 * the waitlist. It shows nothing, and a feed that cannot be read leaves the screens on their timer.
 */
export function useEventFeed(venueId: string | null) {
  const queryClient = useQueryClient();
  const handsOff = useHandsOff();
  const queryKey = ["events", venueId];
  useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      followEvents(
        { queryClient, venueId: venueId as string, signal, handsOff },
        queryClient.getQueryData<string | null>(queryKey) ?? storedCursor(venueId as string),
      ),
    enabled: venueId !== null,
    retry: false,
    // Refused, down or starting over, it goes at the pace of the timer it adds to.
    refetchInterval: ({ state }) => (state.status === "error" || state.data === null ? REFRESH_MS : EVENTS_MS),
    refetchOnWindowFocus: "always",
    meta: HELPER,
    // Nothing is drawn from it.
    notifyOnChangeProps: [],
  });
}
