import { useQuery } from "@tanstack/react-query";
import { useOpensBeforeDayChange } from "@/hooks/use-opens-before-day-change";
import { api, type PacingService, type PacingSlot } from "@/lib/api";
import { shiftIso } from "@/lib/date";
import { ofNight } from "@/lib/night";

export type NightPacingSlot = PacingSlot & { date: string; nextDay: boolean };

/** A pacing answer names no date per slot: they run from the opening, and a time before it is on the next day. */
const dated = (day: string, pacing: PacingService[]): [string, (PacingSlot & { date: string })[]][] =>
  pacing.map(({ service, slots }) => [
    service,
    slots.map((slot) => ({ ...slot, date: slot.time < slots[0].time ? shiftIso(day, 1) : day })),
  ]);

/** The pacing of a night, by service. */
export function usePacing(venueId: string, night: string, dayChangeTime: string) {
  const both = useOpensBeforeDayChange(venueId, dayChangeTime);
  return useQuery({
    queryKey: ["pacing", venueId, night, dayChangeTime, both],
    queryFn: async () => {
      const read = async (day: string) => dated(day, (await api.getPacing(venueId, day)).pacing);
      const [own, next] = await Promise.all([read(night), both ? read(shiftIso(night, 1)) : []]);
      return ofNight(night, dayChangeTime, own, next).map(([service, slots]) => ({
        service,
        slots: slots.map((slot): NightPacingSlot => ({ ...slot, nextDay: slot.date !== night })),
      }));
    },
    enabled: both !== undefined,
  });
}
