// How long the people at a table hold it (C156, ADR-0033 decision 6). The stored window is the plan; this is the room.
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
 * What a `seated` party holds at `now`. While the venue's day is the one of its booking: from the start of that day when
 * it sat before its hour, and once its planned end has come, until the day changes. On any other day, what was planned.
 *
 * The start is the day's and not the minute it sat, which the reservation does not store. A minute would also have to
 * agree with the clock of the tablet that asks.
 */
export function seatedHold(planned: Window, venue: VenueDay, now: Date): Window {
  const { startsAt, endsAt } = planned;
  const night = nightOf(startsAt, venue.dayChangeTime, venue.timezone);
  if (nightOf(now, venue.dayChangeTime, venue.timezone) !== night) return { startsAt, endsAt };
  const day = nightRange(night, venue.dayChangeTime, venue.timezone);
  return {
    startsAt: startsAt > now ? day.start : startsAt,
    endsAt: endsAt > now || endsAt > day.end ? endsAt : day.end,
  };
}

/** For how many whole minutes a party has kept its tables past its planned end. Null while it is not doing so. */
export function overdueMinutes(party: Window & { status: string }, venue: VenueDay, now: Date): number | null {
  if (party.status !== "seated" || party.endsAt > now || seatedHold(party, venue, now).endsAt <= now) return null;
  return Math.floor((now.getTime() - party.endsAt.getTime()) / 60_000);
}
