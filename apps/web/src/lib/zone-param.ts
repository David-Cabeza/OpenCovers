import { useCallback, useSyncExternalStore } from "react";

/**
 * The zone a plan shows lives in the address as `?zone=Terraza&zoneVenue=…`, so a change of date or time and a
 * reload (F5) keep it. No `zone` means every zone, which is the default; an empty one means the tables with no zone.
 * The venue it was picked in travels with it, so another venue never inherits it, even one with a zone of the same name.
 *
 * The floor view and the room editor keep a choice each: arranging one room in Settings must not leave the service
 * plan showing only that room.
 */
const PARAMS = {
  floor: { zone: "zone", venue: "zoneVenue" },
  editor: { zone: "editZone", venue: "editZoneVenue" },
};
export type ZonePlace = keyof typeof PARAMS;
const EVENT = "opencovers:zone";

function write(place: ZonePlace, venueId: string, zone: string | null) {
  const url = new URL(window.location.href);
  if (zone === null) {
    url.searchParams.delete(PARAMS[place].zone);
    url.searchParams.delete(PARAMS[place].venue);
  } else {
    url.searchParams.set(PARAMS[place].zone, zone);
    url.searchParams.set(PARAMS[place].venue, venueId);
  }
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("popstate", onChange);
  };
}

/** The zone picked in this venue, or null for every zone. Whether the venue still has it is for the caller to say. */
export function useZoneParam(venueId: string, place: ZonePlace): [string | null, (zone: string | null) => void] {
  const picked = useSyncExternalStore(subscribe, () => {
    const query = new URLSearchParams(window.location.search);
    return query.get(PARAMS[place].venue) === venueId ? query.get(PARAMS[place].zone) : null;
  });
  return [picked, useCallback((zone: string | null) => write(place, venueId, zone), [place, venueId])];
}
