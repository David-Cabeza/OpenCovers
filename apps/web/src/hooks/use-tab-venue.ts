import { useEffect, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import type { api } from "@/lib/api";
import { setVenueParam } from "@/lib/venue-address";
import { useUiStore } from "@/stores/ui-store";

/**
 * Keeps the tab's venue in its address. Signed out, the address and the device forget it, and only this page's memory
 * holds it, with whose it was, for the same account to come back to. With no `userId` and not `signedOut`, the session
 * has not been read, which touches nothing.
 */
export function useTabVenue(userId: string | null, signedOut: boolean) {
  const held = useRef<{ userId: string; venueId: string } | null>(null);
  useLayoutEffect(() => {
    if (signedOut) useUiStore.setState({ venueId: null });
    else if (!userId) return;
    else if (held.current?.userId !== userId) held.current = null;
    else if (!useUiStore.getState().venueId) useUiStore.setState({ venueId: held.current.venueId });
    const sync = () => {
      const { venueId } = useUiStore.getState();
      if (userId && venueId) held.current = { userId, venueId };
      setVenueParam(userId ? venueId : null);
    };
    sync();
    const unsubscribe = useUiStore.subscribe(sync);
    // An older history entry can name another venue.
    window.addEventListener("popstate", sync);
    return () => {
      unsubscribe();
      window.removeEventListener("popstate", sync);
    };
  }, [userId, signedOut]);
}

/** Says something that names the venue on screen, so it goes when that is another one. */
function sayOfVenue(venueId: string, message: string) {
  const id = `venue:${venueId}`;
  toast.warning(message, { id, duration: Infinity });
  const stop = useUiStore.subscribe((s) => {
    if (s.venueId === venueId) return;
    stop();
    toast.dismiss(id);
  });
}

type Venue = Awaited<ReturnType<typeof api.listVenues>>["venues"][number];

/**
 * The venue to draw: the tab's, when the account's list has it. Otherwise the first of theirs takes its place, and it
 * is said when there was one, without saying whether that one exists, or when they have several to have been in. A
 * list being read again may still bring the tab's.
 */
export function useOwnVenue(venues: Venue[], reading: boolean): Venue | undefined {
  const venueId = useUiStore((s) => s.venueId);
  useEffect(() => {
    // Read again: signing back in has put the tab's venue back by now, and this render did not see it.
    const { venueId: current, setVenue } = useUiStore.getState();
    const first = venues[0];
    if (!first || venues.some((v) => v.id === current) || (current && reading)) return;
    setVenue(first.id);
    if (current) sayOfVenue(first.id, t("layout.dashboard.venueNotYours", { venue: first.name }));
    else if (venues.length > 1) sayOfVenue(first.id, t("layout.dashboard.venueChosen", { venue: first.name }));
  }, [venues, venueId, reading]);
  return venues.find((v) => v.id === venueId);
}
