import { focusManager, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { isApiError } from "@/lib/error-message";

/** How often a service screen asks for new events. One small read, not rate limited, so ten screens are 2 a second. */
export const EVENTS_MS = 5_000;

const PAGE = 1000;

/** Where this browser keeps how far it has read, by venue: a feed read from its start is the venue's whole history. */
const CURSOR_PREFIX = "oc-events-cursor:";

export function storedCursor(venueId: string): string | null {
  try {
    return window.localStorage.getItem(CURSOR_PREFIX + venueId);
  } catch {
    return null;
  }
}

function storeCursor(venueId: string, cursor: string | null) {
  try {
    if (cursor === null) window.localStorage.removeItem(CURSOR_PREFIX + venueId);
    else window.localStorage.setItem(CURSOR_PREFIX + venueId, cursor);
  } catch {
    // Storage can be blocked, and then the next visit reads the feed from its start.
  }
}

/**
 * Reads the agenda, the floor plan and a booking that is open for editing again. The unclosed bookings of earlier nights
 * and the count of upcoming ones, also under `agenda`, and the availability keep their own times: those reads are rate
 * limited by account (C28), which several screens can share.
 */
async function reread(queryClient: QueryClient, venueId: string) {
  const filter = {
    predicate: ({ queryKey: [name, venue, third] }: { queryKey: readonly unknown[] }) =>
      venue === venueId && (name === "floor" || name === "editing" || (name === "agenda" && third !== "unclosed" && third !== "upcoming")),
  };
  // A read already on its way may have left before the event, so it is waited for, never doubled.
  if (queryClient.isFetching(filter) > 0) {
    await queryClient.refetchQueries({ ...filter, fetchStatus: "fetching" }, { cancelRefetch: false });
  }
  // Hidden, the screens are only marked as old: they read again when the tab is back.
  const refetchType = focusManager.isFocused() ? "active" : "none";
  await queryClient.invalidateQueries({ ...filter, refetchType }, { cancelRefetch: false });
}

/**
 * Follows the feed from `cursor` to its end and, if anything had happened, reads the screens again, once. Answers the
 * cursor to go on from, or null when the server no longer takes this one: what it missed is unknown, so the screens are
 * read again and the feed starts over.
 */
export async function followEvents(
  { queryClient, venueId, signal, handsOff }: {
    queryClient: QueryClient;
    venueId: string;
    signal: AbortSignal;
    /** Settles when nobody is touching the screen. */
    handsOff: () => Promise<void>;
  },
  cursor: string | null,
): Promise<string | null> {
  let happened = false;
  try {
    for (;;) {
      const page = await api.listEvents(venueId, cursor, PAGE);
      happened ||= page.events.length > 0;
      if (signal.aborted) return cursor;
      cursor = page.nextCursor;
      storeCursor(venueId, cursor);
      if (page.events.length < PAGE || !focusManager.isFocused()) return cursor;
    }
  } catch (err) {
    if (!isApiError(err, "expired_cursor") && !isApiError(err, "invalid_request")) throw err;
    happened = true;
    storeCursor(venueId, null);
    return null;
  } finally {
    // Also after a failure or a change of venue: these events are read, and will not be met again.
    if (happened) {
      await handsOff();
      await reread(queryClient, venueId);
    }
  }
}
