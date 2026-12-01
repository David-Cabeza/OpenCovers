import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { liveQuery } from "@/lib/refresh";

/** The reservations of a night, whatever calendar date each is on (C101). */
export function useAgenda(venueId: string | null, night: string, { live = false }: { live?: boolean } = {}) {
  return useQuery({
    queryKey: ["agenda", venueId, night],
    queryFn: () => api.agenda(venueId as string, night),
    enabled: Boolean(venueId),
    ...(live ? liveQuery : {}),
  });
}
