import { useQuery } from "@tanstack/react-query";
import { useOpensBeforeDayChange } from "@/hooks/use-opens-before-day-change";
import { api, type MoveRead } from "@/lib/api";
import { shiftIso } from "@/lib/date";
import { ofNight } from "@/lib/night";

/** A time of the grid of a night, with the date a write or a read of that time takes. */
export interface NightSlot {
  time: string;
  date: string;
  /** After midnight: `date` is the day after the night. */
  nextDay: boolean;
  available: boolean;
}

/** The free and taken times of a night, by service. */
export function useAvailability(
  venueId: string | null,
  night: string,
  partySize: number,
  dayChangeTime: string,
  move?: MoveRead,
) {
  const both = useOpensBeforeDayChange(venueId, dayChangeTime);
  return useQuery({
    queryKey: ["availability", venueId, night, partySize, move?.reservationId, move?.zone, dayChangeTime, both],
    queryFn: async (): Promise<[string, NightSlot[]][]> => {
      const read = async (date: string) =>
        Object.entries((await api.availability(venueId as string, date, partySize, move)).availability);
      const [own, next] = await Promise.all([read(night), both ? read(shiftIso(night, 1)) : []]);
      return ofNight(night, dayChangeTime, own, next).map(([service, slots]) => [
        service,
        slots.map(({ time, date, available }) => ({ time, date, available, nextDay: date !== night })),
      ]);
    },
    enabled: Boolean(venueId) && both !== undefined,
    // The times of a move are picked from at once, so none kept from before is ever shown. A refused read is not asked
    // again: it says the booking changed.
    ...(move ? { staleTime: 0, gcTime: 0, retry: false } : {}),
  });
}
