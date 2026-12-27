/**
 * The venue a tab is on lives in its address as `?venue=<id>`, so a reload brings back that tab's venue and not the
 * one another tab chose last. Nothing says whose it is: the list the server gives the account decides whether it opens.
 */
const PARAM = "venue";

export const readVenueParam = (): string | null => new URLSearchParams(window.location.search).get(PARAM) || null;

/** Writes it on the app's own pages only: `/oauth/consent` reads its query as the server signed it. */
export function setVenueParam(venueId: string | null): void {
  const url = new URL(window.location.href);
  if (url.pathname !== "/" && url.pathname !== "/index.html") return;
  if (venueId) url.searchParams.set(PARAM, venueId);
  else url.searchParams.delete(PARAM);
  const next = url.pathname + url.search + url.hash;
  if (next !== window.location.pathname + window.location.search + window.location.hash) {
    window.history.replaceState(window.history.state, "", next);
  }
}
