import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { statusLabel } from "@/components/agenda/status-badge";
import { sendBookingWrite, useBookingWriteKit, useDoubts } from "@/hooks/use-booking-write";
import { t, type MessageKey } from "@/i18n";
import { api, ApiError, type Reservation } from "@/lib/api";
import { errorMessage, isApiError, isUnknownOutcome, writeErrorMessage } from "@/lib/error-message";
import { refreshBookings, rememberReservation, rereadReservation } from "@/lib/reservation-cache";

const UNDO_MS = 10_000;

type Undo = { marked: Reservation; lateMinutes?: number | null };
type Change = { reservation: Reservation; status: string };

/** The button that asks for each status. */
const ACTIONS: Record<string, MessageKey> = { seated: "service.seat", attended: "service.attended", no_show: "service.noShow" };

/** New every time: a pressed message takes a moment to leave, and would take one with the same id with it. */
const messageId = (id: string) => `status:${id}:${crypto.randomUUID()}`;

/** A message about a booking takes the place of the one before, whose "Undo" would be of an older change. */
const dropMessages = (id: string) => {
  for (const shown of toast.getToasts()) {
    if (String(shown.id).startsWith(`status:${id}:`)) toast.dismiss(shown.id);
  }
};

/** Why the engine kept the status, for the refusals that trying again does not change. */
function undoRefusal(err: unknown, r: Reservation): string | null {
  const status = statusLabel(r.status);
  const name = r.guest.name;
  if (isApiError(err, "slot_taken")) {
    return name ? t("reservation.undo.tableGiven", { name, status }) : t("reservation.undo.tableGivenUnnamed", { status });
  }
  if (isApiError(err, "table_occupied")) return t("reservation.undo.tableOccupied", { status });
  if (isApiError(err, "table_required")) return t("reservation.undo.noTable", { status });
  if (isApiError(err, "no_suitable_table")) return t("reservation.undo.full", { status });
  return null;
}

/** Changes the status of a booking, says so with a way to undo it for ten seconds, and undoes it. */
export function useStatusChange(
  venueId: string,
  onTableRequired?: (open: (current: Reservation | null) => Reservation) => void,
) {
  const queryClient = useQueryClient();
  const { name, onRead } = useBookingWriteKit(venueId);
  const doubts = useDoubts(venueId);

  /** What is stored now, on every screen, after a write was refused. */
  const reread = async (id: string) => {
    const fresh = await rereadReservation(venueId, id);
    if (typeof fresh !== "string") rememberReservation(queryClient, venueId, fresh);
    refreshBookings(queryClient, venueId);
    return fresh;
  };

  const undoing = useMutation({
    mutationKey: ["undo-status", venueId],
    // Without this a write made with no network is held, says nothing and leaves by itself when the network returns.
    networkMode: "always",
    mutationFn: ({ marked, lateMinutes }: Undo): Promise<Reservation> => {
      const action = t("reservation.undo.action");
      const to = marked.undoTo;
      return sendBookingWrite({
        booking: marked,
        part: "status",
        request: "undo",
        action,
        what: name(marked, marked.tables, action),
        claims: to ? { tables: marked.tables ?? [], now: to === "seated" } : undefined,
        send: (key) => api.undoStatus(marked.venueId, marked.id, marked.version, key),
        done: (stored) => stored.status === to && stored.version > marked.version,
        again: () => undoing.mutate({ marked, lateMinutes }),
        onRead,
      });
    },
    onSuccess: (saved, { lateMinutes }) => {
      dropMessages(saved.id);
      const done = t(saved.status === "seated" ? "reservation.undo.seated" : "reservation.undo.booked");
      // The engine deletes the notice when the booking leaves `booked`, so only this screen still knows of it (ADR-0063).
      const lost = lateMinutes ? t("reservation.undo.lateLost", { minutes: lateMinutes }) : null;
      toast.success(lost ? `${done} ${lost}` : done, { id: messageId(saved.id), ...(lost && { duration: UNDO_MS }) });
      rememberReservation(queryClient, venueId, saved);
      refreshBookings(queryClient, venueId);
    },
    onError: async (err, { marked, lateMinutes }) => {
      dropMessages(marked.id);
      if (isUnknownOutcome(err)) return refreshBookings(queryClient, venueId);
      const refused = undoRefusal(err, marked);
      const fresh = await reread(marked.id);
      if (refused) toast.error(refused);
      else if (fresh === "gone") toast.error(t("agenda.unclosed.gone"));
      else if (fresh === "unread") toast.error(writeErrorMessage(err, t("reservation.undo.failed")));
      else if (fresh.status !== marked.status) {
        toast.error(t("agenda.unclosed.alreadyChanged", { status: statusLabel(fresh.status) }));
      } else {
        // Nothing was undone and it still can be: Service has no other place to do it from.
        const text = isApiError(err, "reservation_changed") ? t("agenda.unclosed.changed") : t("reservation.undo.failed");
        toast.error(text, { id: messageId(fresh.id), action: undoAction(fresh, lateMinutes) });
      }
    },
  });

  /**
   * Sends an undo, unless one of this booking is on its way or has taken this change back already. Asked of the cache and
   * not of this hook: the message and the row's menu can be of two screens, and a pressed message takes a moment to leave.
   */
  const undo = (marked: Reservation, lateMinutes?: number | null) => {
    const sent = queryClient.getMutationCache().findAll({ mutationKey: ["undo-status", venueId] }).some(({ state }) => {
      const before = (state.variables as Undo).marked;
      return before.id === marked.id && (state.status === "pending" || (state.status === "success" && before.version >= marked.version));
    });
    if (!sent) undoing.mutate({ marked, lateMinutes });
  };

  const undoAction = (marked: Reservation, lateMinutes?: number | null) =>
    marked.undoTo ? { label: t("reservation.undo.action"), onClick: () => undo(marked, lateMinutes) } : undefined;

  /**
   * Says the change is done. `lateMinutes` is the late notice the booking had before it. `undoElsewhere` says where it is
   * undone, for a change that this message cannot take back whole.
   */
  const announce = (saved: Reservation, { lateMinutes, undoElsewhere }: { lateMinutes?: number | null; undoElsewhere?: string } = {}) => {
    dropMessages(saved.id);
    const action = undoElsewhere ? undefined : undoAction(saved, lateMinutes);
    toast.success(t("agenda.statusChanged", { status: statusLabel(saved.status) }), {
      id: messageId(saved.id),
      description: undoElsewhere,
      action,
      ...((action || undoElsewhere) && { duration: UNDO_MS }),
    });
  };

  const change = useMutation({
    networkMode: "always",
    mutationFn: ({ reservation, status }: Change): Promise<Reservation> => {
      const action = t(ACTIONS[status]);
      return sendBookingWrite({
        booking: reservation,
        part: "status",
        request: status,
        action,
        what: name(reservation, reservation.tables, action),
        claims: status === "seated" ? { tables: reservation.tables ?? [], now: true } : undefined,
        send: async (key, replaced) => {
          // The engine takes no version with a status, and a no-show frees the tables: it is read first, so that it is
          // not written over a change made since the question was asked.
          if (status === "no_show") {
            const stored = await api.getReservation(reservation.venueId, reservation.id);
            if (stored.version !== reservation.version) throw new ApiError("reservation_changed", 409);
            // The host asked for something else while it was being read, as when the party walks in.
            if (replaced()) throw new ApiError("replaced", 409);
          }
          return api.setStatus(reservation.venueId, reservation.id, status, key);
        },
        done: (stored) => stored.status === status,
        again: () => change.mutate({ reservation, status }),
        onRead,
      });
    },
    onSuccess: (saved, { reservation }) => {
      announce(saved, { lateMinutes: reservation.lateMinutes });
      rememberReservation(queryClient, venueId, saved);
      refreshBookings(queryClient, venueId);
    },
    onError: async (err, { reservation, status }) => {
      if (isUnknownOutcome(err)) {
        refreshBookings(queryClient, venueId);
      } else if (isApiError(err, "table_required")) {
        toast.error(errorMessage(err, t("agenda.assignFirst")));
        // A refusal can come long after: it must not take the dialog of another booking's tables.
        onTableRequired?.((current) => current ?? reservation);
      } else if (isApiError(err, "table_occupied")) {
        toast.error(errorMessage(err, t("agenda.updateFailed")), { duration: 10_000 });
        refreshBookings(queryClient, venueId);
      } else if (isApiError(err, "replaced")) {
        const what = name(reservation, reservation.tables, t(ACTIONS[status]));
        toast.error(t("unsure.refused", { what, reason: "" }).trim());
      } else if (status === "no_show" && (isApiError(err, "invalid_transition") || isApiError(err, "reservation_changed"))) {
        // Refused by the engine or by the read before it. It refuses with one code for two reasons: the clock of this
        // device runs ahead, or somebody changed the booking first.
        const fresh = await reread(reservation.id);
        const what = name(reservation, reservation.tables, t(ACTIONS[status]));
        if (typeof fresh === "string") toast.error(errorMessage(err, t("agenda.updateFailed")), { description: what });
        else if (fresh.status !== "booked") {
          toast.error(t("agenda.unclosed.alreadyChanged", { status: statusLabel(fresh.status) }), { description: what });
        } else if (fresh.version !== reservation.version) {
          toast.error(t("unsure.refused", { what, reason: t("agenda.unclosed.changed") }));
        } else toast.error(t("reservation.noShow.tooEarly"), { description: what });
      } else toast.error(errorMessage(err, t("agenda.updateFailed")));
    },
  });

  const sending = change.isPending ? change.variables.reservation.id : undoing.isPending ? undoing.variables.marked.id : null;
  // One in doubt no longer holds its buttons grey: pressed again it is the same write, under the same key.
  const savingId = sending !== null && doubts.has(sending) ? null : sending;
  return { change, undo, announce, savingId };
}
