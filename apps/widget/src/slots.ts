import type { PublicAvailability, PublicSlot } from "./api";

/** A start the guest can pick, with the date a create sends. `nextDay`: it is after midnight of the chosen date. */
export interface BookableSlot extends PublicSlot {
  date: string;
  nextDay: boolean;
}

/** The times of an availability answer for `date`: the date's own, then those after midnight (C98). */
export function bookableSlots(date: string, answer: PublicAvailability): BookableSlot[] {
  const on = (part: { times: string[]; slots?: PublicSlot[] }, day: string, nextDay: boolean) =>
    (part.slots ?? part.times.map((time) => ({ time }))).map((slot) => ({ ...slot, date: day, nextDay }));
  const after = answer.afterMidnight;
  return [...on(answer, date, false), ...(after ? on(after, after.date, true) : [])];
}

/** One clock time can be listed for both dates, so a slot is known by both. */
export const slotKey = (slot: { date: string; time: string }) => `${slot.date} ${slot.time}`;
