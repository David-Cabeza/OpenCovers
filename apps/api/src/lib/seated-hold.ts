// How long the people at a table hold it (C159, ADR-0033 decision 6). The stored window is the plan; this is the room.
import { nightOf, nightRange } from "./time";

export interface Window {
  startsAt: Date;
  endsAt: Date;
}

/** What says when the venue's day starts and ends (C100). */
export interface VenueDay {
  timezone: string;
  dayChangeTime: string;
}

/**
 * How long before its hour a party can sit when the day of its booking has not begun, as with a booking at 00:15 where
 * the day changes at 00:00. The staff app calls these the bookings about to arrive (`SOON_MINUTES`).
 */
const SEAT_AHEAD_MS = 30 * 60_000;

/**
 * What seating the party means at `now`. `here`: it takes the table now. `ahead`: its day is still to come, so nobody
 * sits. `past`: its day is over, so it is only a record and puts nobody at the table.
 */
export function seating(startsAt: Date, venue: VenueDay, now: Date): "past" | "here" | "ahead" {
  const night = nightOf(startsAt, venue.dayChangeTime, venue.timezone);
  const tonight = nightOf(now, venue.dayChangeTime, venue.timezone);
  if (night < tonight) return "past";
  return night === tonight || startsAt.getTime() - now.getTime() <= SEAT_AHEAD_MS ? "here" : "ahead";
}

/**
 * What a `seated` party holds at `now`. While it is `here`: from the start of the day when its hour has not come, or
 * from the first minute it could sit when that day has not begun; and once its planned end has come, until the day
 * changes. Otherwise, what was planned.
 *
 * The start is not the minute it sat, which the reservation does not store. A minute would also have to agree with the
 * clock of the tablet that asks.
 */
export function seatedHold(planned: Window, venue: VenueDay, now: Date): Window {
  const { startsAt, endsAt } = planned;
  if (seating(startsAt, venue, now) !== "here") return { startsAt, endsAt };
  const day = nightRange(nightOf(startsAt, venue.dayChangeTime, venue.timezone), venue.dayChangeTime, venue.timezone);
  const since = day.start > now ? new Date(startsAt.getTime() - SEAT_AHEAD_MS) : day.start;
  return {
    startsAt: startsAt > now ? since : startsAt,
    endsAt: endsAt > now || endsAt > day.end ? endsAt : day.end,
  };
}

/**
 * For how many whole minutes a party had kept its tables past its planned end at `at`, which is `now` unless an earlier
 * moment is asked for. Null while it was within its time or the first minute after, and once it holds them no more.
 */
export function overdueMinutes(party: Window & { status: string }, venue: VenueDay, now: Date, at = now): number | null {
  if (party.status !== "seated" || seatedHold(party, venue, now).endsAt <= now) return null;
  const minutes = Math.floor((Math.min(at.getTime(), now.getTime()) - party.endsAt.getTime()) / 60_000);
  return minutes > 0 ? minutes : null;
}
