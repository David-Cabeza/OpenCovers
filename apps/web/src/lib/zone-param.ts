import { useCallback, useSyncExternalStore } from "react";

/**
 * The zone the floor plan shows lives in the address as `?zone=Terraza&zoneVenue=…`, so a change of date or time and a
 * reload (F5) keep it. No `zone` means every zone, which is the default; an empty one means the tables with no zone.
 * The venue it was picked in travels with it, so another venue never inherits it, even one with a zone of the same name.
 */
const PARAM = "zone";
const VENUE = "zoneVenue";
const EVENT = "opencovers:zone";

function write(venueId: string, zone: string | null) {
  const url = new URL(window.location.href);
  if (zone === null) {
    url.searchParams.delete(PARAM);
    url.searchParams.delete(VENUE);
  } else {
    url.searchParams.set(PARAM, zone);
    url.searchParams.set(VENUE, venueId);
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
export function useZoneParam(venueId: string): [string | null, (zone: string | null) => void] {
  const picked = useSyncExternalStore(subscribe, () => {
    const query = new URLSearchParams(window.location.search);
    return query.get(VENUE) === venueId ? query.get(PARAM) : null;
  });
  return [picked, useCallback((zone: string | null) => write(venueId, zone), [venueId])];
}
