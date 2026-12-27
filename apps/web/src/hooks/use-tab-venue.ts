import { useEffect, useLayoutEffect } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import type { api } from "@/lib/api";
import { setVenueParam } from "@/lib/venue-address";
import { useUiStore } from "@/stores/ui-store";

/** Signed out, the tab and the device forget the venue. `unknown` is a session not read yet, which touches nothing. */
export function useVenueInAddress(account: "in" | "out" | "unknown") {
  useLayoutEffect(() => {
    if (account === "unknown") return;
    if (account === "out") useUiStore.setState({ venueId: null });
    const sync = () => setVenueParam(account === "in" ? useUiStore.getState().venueId : null);
    sync();
    const unsubscribe = useUiStore.subscribe(sync);
    // An older history entry can name another venue.
    window.addEventListener("popstate", sync);
    return () => {
      unsubscribe();
      window.removeEventListener("popstate", sync);
    };
  }, [account]);
}

type Venue = Awaited<ReturnType<typeof api.listVenues>>["venues"][number];

/**
 * The venue to draw: the tab's, when the account's list has it. Otherwise the first of theirs takes its place, and it
 * is said when there was one, without saying whether that one exists. A list being read again may still bring it.
 */
export function useOwnVenue(venues: Venue[], reading: boolean): Venue | undefined {
  const venueId = useUiStore((s) => s.venueId);
  const own = venues.find((v) => v.id === venueId);
  const first = venues[0];
  useEffect(() => {
    if (own || !first || (venueId && reading)) return;
    useUiStore.getState().setVenue(first.id);
    if (venueId) {
      toast.warning(t("layout.dashboard.venueNotYours", { venue: first.name }), { id: "venue-not-yours", duration: Infinity });
    }
  }, [own, first, venueId, reading]);
  return own;
}
