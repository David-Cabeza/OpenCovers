import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAgenda } from "@/hooks/use-agenda";
import { useVenueConfig } from "@/hooks/use-venue-config";
import { api } from "@/lib/api";
import { minutesOf, shiftIso } from "@/lib/date";
import { nightOfDateTime } from "@/lib/night";
import { liveQuery } from "@/lib/refresh";
import { turnOf } from "@/lib/venue-config";

const DAY_MINUTES = 24 * 60;

/** Minutes from the midnight that starts `from` to that time of `date`. */
const minutesFrom = (from: string, date: string, time: string) =>
  ((Date.parse(date) - Date.parse(from)) / 86_400_000) * DAY_MINUTES + minutesOf(time);

interface NewHold {
  date: string;
  time: string;
  partySize: number;
  dayChangeTime: string;
}

/**
 * The tables a new booking at that time cannot take, with the name of who has each, for as long as the venue holds a
 * table for that party. The floor read says who has a table at that minute: it knows the minutes each booking was
 * given and the parties that stayed on (C159). The agenda adds the bookings that start before the new one would end.
 * `busy` is null until all of it is read, and then no table is known to be free.
 */
export function useBusyTables(venueId: string | null, { date, time, partySize, dayChangeTime }: NewHold) {
  const asked = time ? venueId : null;
  const config = useVenueConfig(asked, { watch: true });
  const floor = useQuery({
    queryKey: ["floor", asked, "held", date, time],
    queryFn: () => api.getFloorPlan(asked as string, "date", date, time),
    enabled: Boolean(asked),
    ...liveQuery,
    staleTime: 0,
  });
  const minutes = config.data ? turnOf(config.data, partySize) : 0;
  const night = time ? nightOfDateTime(date, time, dayChangeTime) : date;
  const intoNight = (minutesOf(time || dayChangeTime) - minutesOf(dayChangeTime) + DAY_MINUTES) % DAY_MINUTES;
  const runsOn = intoNight + minutes > DAY_MINUTES;
  const agenda = useAgenda(asked, night, { live: true, asked: true });
  const next = useAgenda(runsOn ? asked : null, shiftIso(night, 1), { live: true, asked: true });

  const reads = [floor, agenda, ...(runsOn ? [next] : [])];
  const failed = config.isError || reads.some((read) => read.isError);
  const known = !failed && Boolean(config.data) && reads.every((read) => read.isFetchedAfterMount);

  const busy = useMemo(() => {
    if (!known) return null;
    const map = new Map<string, string>();
    for (const table of floor.data?.tables ?? []) if (table.occupied) map.set(table.id, table.guestName ?? "");
    const at = minutesOf(time);
    for (const r of [...(agenda.data?.reservations ?? []), ...(runsOn ? (next.data?.reservations ?? []) : [])]) {
      if (r.status !== "booked" && r.status !== "seated") continue;
      const after = minutesFrom(date, r.date, r.time) - at;
      if (after < 0 || after >= minutes) continue;
      for (const id of r.tables ?? []) map.set(id, r.guest.name ?? "");
    }
    return map;
  }, [known, floor.data, agenda.data, next.data, runsOn, date, time, minutes]);

  const retry = () => {
    for (const read of [config, ...reads]) if (read.isError) void read.refetch();
  };

  return { busy, failed: Boolean(asked) && failed, retry };
}
