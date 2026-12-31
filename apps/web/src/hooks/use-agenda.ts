import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { liveQuery } from "@/lib/refresh";

/**
 * The reservations of a night, whatever calendar date each is on (C101). `asked` is for a reader that must not go by
 * an answer kept from before: it asks again each time, and `isFetchedAfterMount` says when the answer is in.
 */
export function useAgenda(venueId: string | null, night: string, { live = false, asked = false }: { live?: boolean; asked?: boolean } = {}) {
  return useQuery({
    queryKey: ["agenda", venueId, night],
    queryFn: () => api.agenda(venueId as string, night),
    enabled: Boolean(venueId),
    ...(live ? liveQuery : {}),
    ...(asked ? { staleTime: 0 } : {}),
  });
}
