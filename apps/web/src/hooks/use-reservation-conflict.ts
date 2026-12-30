import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SLOW_MS } from "@/hooks/use-keyed-write";
import { api, type Reservation } from "@/lib/api";
import { HELPER } from "@/lib/query-client";
import { liveQuery, REFRESH_MS } from "@/lib/refresh";
import { refreshBookings, rememberReservation, rereadReservation } from "@/lib/reservation-cache";

/** Why the last save of a dialog was refused, once the booking has been asked for again. */
export type Conflict =
  /** `base` is what is stored now. `withdrawn`: the deletion of allergies and diets went through all the same. */
  | { kind: "changed"; withdrawn: boolean; dietary?: DietaryRefusal }
  /** The allergies and diets of a booking that takes no other change were deleted, and nothing else was entered. */
  | { kind: "deleted" }
  | { kind: "gone" }
  | { kind: "unread"; dietary?: DietaryRefusal };

/** The change of allergies and diets that this window can no longer save (ADR-0027). */
export interface DietaryRefusal {
  asked: "deletion" | "change";
  /** Nothing else was left to save. */
  alone: boolean;
  /** What is stored now is what was asked for, by the hand of somebody else or of a save whose answer was lost. */
  met: boolean;
}

/** Whether the engine takes changes to the details of a booking. A deletion of allergies and diets it takes on every status. */
export const canEditDetails = (status: string) => ["booked", "seated", "attended"].includes(status);

/**
 * What a dialog that edits a booking compares its form with and takes its `version` from. It is the reservation the
 * dialog opened with, whatever the screen behind reads later, until a save is refused and it is read again.
 *
 * With `watch`, the booking is also read when the screens behind are, and followed only once it can no longer be edited:
 * `onClosed` puts the form on what is stored and answers what to say. A booking that can be edited again starts over, as
 * if it had just been opened.
 */
export function useReservationConflict(
  venueId: string,
  reservation: Reservation | null,
  watch?: { on: boolean; onClosed: (from: Reservation, to: Reservation, said: Conflict | null) => Conflict | null },
) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<{
    opened: Reservation | null;
    base: Reservation | null;
    conflict: Conflict | null;
    /** A save of this opening was refused because the booking had changed. */
    refused: boolean;
    /** That save had a change of allergies and diets, and this opening sends no other. */
    dietaryOff: boolean;
  }>({ opened: reservation, base: reservation, conflict: null, refused: false, dietaryOff: false });
  const shown = useRef(reservation);
  // One for each time the dialog is opened or moved to another booking: a save of an earlier one must leave this alone.
  const opening = useRef(0);
  const [saving, setSaving] = useState(false);

  // Before the screen is drawn: a dialog already open turns its fields on with this.
  useLayoutEffect(() => {
    shown.current = reservation;
    opening.current += 1;
    setSaving(false);
    setState({ opened: reservation, base: reservation, conflict: null, refused: false, dietaryOff: false });
  }, [reservation]);

  const { data: read } = useQuery({
    queryKey: ["editing", venueId, reservation?.id],
    queryFn: () => api.getReservation(venueId, (reservation as Reservation).id),
    enabled: watch?.on === true && reservation !== null,
    // The dialog opens on a read of a moment ago, so the first one of its own can wait.
    initialData: reservation ?? undefined,
    staleTime: REFRESH_MS,
    gcTime: 0,
    retry: false,
    meta: HELPER,
    ...liveQuery,
  });
  const { base } = state;
  useLayoutEffect(() => {
    // A save on its way has the first word: its answer says whether it was in time.
    if (!watch?.on || saving || !read || !base || read.id !== base.id || read.version <= base.version) return;
    if (!canEditDetails(read.status)) setState({ ...state, base: read, conflict: watch.onClosed(base, read, state.conflict) });
    else if (!canEditDetails(base.status)) setState({ ...state, opened: read, base: read, conflict: null });
  }, [read, saving, base]);

  /** The only change that a booking which takes no other one has taken. */
  function deleted(saved: Reservation, conflict: Conflict) {
    setState((prev) => ({ ...prev, opened: canEditDetails(saved.status) ? saved : prev.opened, base: saved, conflict }));
  }

  /**
   * Reads the booking again and refreshes the screens behind. `stillShown` is false when the dialog was closed or
   * moved to another booking meanwhile, and then its form must be left alone. `refusal` is given when allergies and
   * diets were refused, and says how that stands with what is stored now.
   */
  async function reread(refusal?: (fresh?: Reservation) => DietaryRefusal) {
    const opened = reservation as Reservation;
    const fresh = await rereadReservation(venueId, opened.id);
    if (typeof fresh !== "string") rememberReservation(queryClient, venueId, fresh);
    refreshBookings(queryClient, venueId);
    const stillShown = shown.current === opened;
    const dietary = refusal?.(typeof fresh === "string" ? undefined : fresh);
    const conflict: Conflict = fresh === "gone" ? { kind: fresh } : fresh === "unread" ? { kind: fresh, dietary } : { kind: "changed", withdrawn: false, dietary };
    if (stillShown) {
      setState((prev) => ({
        ...prev,
        base: typeof fresh === "string" ? prev.base : fresh,
        conflict,
        refused: true,
        dietaryOff: prev.dietaryOff || dietary !== undefined,
      }));
    }
    return { fresh, conflict, stillShown };
  }

  /**
   * Marks a save of this opening as on its way. `still` says whether the dialog is still on it. `slow` runs when no
   * answer comes, wherever the dialog is by then, so `answered` is called as soon as one does.
   */
  function startSave(slow?: () => void) {
    const mine = opening.current;
    const still = () => opening.current === mine;
    // On the screen before the next touch or key: what comes after the save was sent is not in it.
    flushSync(() => setSaving(true));
    const timer = slow && setTimeout(slow, SLOW_MS);
    const answered = () => clearTimeout(timer);
    return {
      still,
      answered,
      done: () => {
        answered();
        if (still()) setSaving(false);
      },
    };
  }

  const say = (conflict: Conflict | null) => setState((prev) => ({ ...prev, conflict }));
  // `clear` runs before each save, so that a second refusal that reads the same is a new alert and is read out again.
  return { ...state, saving, startSave, reread, deleted, clear: () => say(null), gone: () => say({ kind: "gone" }) };
}
