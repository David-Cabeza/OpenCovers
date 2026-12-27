import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { create } from "zustand";
import { SLOW_MS } from "@/hooks/use-keyed-write";
import { useTablesText } from "@/hooks/use-tables";
import { t } from "@/i18n";
import { api, type Reservation } from "@/lib/api";
import { isApiError, isRefusal, isUnknownOutcome } from "@/lib/error-message";
import { refreshBookings, rememberReservation } from "@/lib/reservation-cache";

/** How often a write in doubt looks at what is stored. */
export const LOOK_MS = 5_000;

/** A change of a booking made with one press, as on the Service screen. */
export interface BookingWrite {
  /** The booking as the person saw it when they asked. */
  booking: Reservation;
  /** What of it changes. A later write of the same part takes the place of this one. */
  part: "status" | "tables" | "late";
  /** Tells a repeat of one write, which goes under the same key, from another write. */
  request: string;
  /** The action, as its button names it. */
  action: string;
  /** Names the write in messages, so that each is about one booking whatever is on the screen. */
  what: string;
  /** The tables it gives to the party, and whether the party sits at them now or at the hour of the booking. */
  claims?: { tables: string[]; now: boolean };
  /** `replaced` is true once another change of the same part was asked, for a send that has not gone out yet. */
  send: (key: string, replaced: () => boolean) => Promise<Reservation>;
  /** True when what is stored shows what was asked. */
  done: (stored: Reservation) => boolean;
  /** Sends it again by the path of the first time, so that the answer does what it did then. */
  again: () => void;
  /** What is stored was read while in doubt. */
  onRead: (stored: Reservation) => void;
}

interface Pending {
  write: BookingWrite;
  key: string;
  toastId: string;
  sending: number;
  /** An answer to this key got lost. */
  lost: boolean;
  /** Without an answer, or too long without one: the screens say that it is not known whether it was saved. */
  doubted: boolean;
}

// Outside the screens: the message of a write in doubt, and its button, stay when the person goes to another one.
const useWrites = create<{ writes: Record<string, Pending> }>(() => ({ writes: {} }));

const idOf = ({ booking, part }: BookingWrite) => `${booking.venueId}:${booking.id}:${part}`;
const pendingOf = (id: string): Pending | undefined => useWrites.getState().writes[id];
const put = (id: string, pending: Pending) => useWrites.setState(({ writes }) => ({ writes: { ...writes, [id]: pending } }));

function drop(id: string) {
  const pending = pendingOf(id);
  if (!pending) return;
  toast.dismiss(pending.toastId);
  useWrites.setState(({ writes }) => ({ writes: Object.fromEntries(Object.entries(writes).filter(([other]) => other !== id)) }));
  rest();
}

/**
 * Sends a write under one `Idempotency-Key`, and keeps it while nobody knows whether it was saved. It is sent only when
 * a person asks: a write that leaves by itself when the network returns can undo what somebody did meanwhile.
 */
export async function sendBookingWrite(write: BookingWrite): Promise<Reservation> {
  const id = idOf(write);
  const before = pendingOf(id);
  const repeat = before?.write.request === write.request && before.write.booking.version === write.booking.version ? before : undefined;
  if (before && !repeat) drop(id);
  const key = repeat?.key ?? crypto.randomUUID();
  put(id, {
    write,
    key,
    toastId: repeat?.toastId ?? crypto.randomUUID(),
    sending: (repeat?.sending ?? 0) + 1,
    lost: repeat?.lost ?? false,
    doubted: repeat?.doubted ?? false,
  });
  const slow = setTimeout(() => doubt(id, key), SLOW_MS);
  try {
    const saved = await write.send(key, () => {
      const later = pendingOf(id);
      return !!later && later.key !== key;
    });
    if (pendingOf(id)?.key === key) drop(id);
    return saved;
  } catch (err) {
    const now = pendingOf(id);
    if (now?.key === key) {
      const unknown = isUnknownOutcome(err);
      put(id, { ...now, sending: now.sending - 1, lost: now.lost || unknown });
      // A refusal says that no send of this key was saved. A rate limit or an ended session says nothing of an earlier one.
      if (unknown || (now.lost && !isRefusal(err))) doubt(id, key);
      else if (now.sending === 1) drop(id);
    }
    throw err;
  } finally {
    clearTimeout(slow);
  }
}

function doubt(id: string, key: string) {
  const pending = pendingOf(id);
  if (pending?.key !== key) return;
  put(id, { ...pending, doubted: true });
  warn(id);
  watch();
}

function warn(id: string) {
  const pending = pendingOf(id);
  if (!pending) return;
  toast.error(t("unsure.closed", { what: pending.write.what, where: t("unsure.agenda") }), {
    id: pending.toastId,
    action: {
      label: t("unsure.again"),
      onClick: (event) => {
        event.preventDefault();
        void sendAgain(id);
      },
    },
  });
}

async function sendAgain(id: string) {
  const pending = pendingOf(id);
  if (!pending) return;
  toast.loading(t("unsure.sending", { what: pending.write.what }), { id: pending.toastId });
  const found = await look(id, true);
  if (found === "unread") warn(id);
  else if (found === "open") pendingOf(id)?.write.again();
}

/**
 * Reads what is stored for a write in doubt. It closes one that shows as saved, and one that must not be sent any more:
 * its table is another party's by now, or the booking has changed since the person saw it.
 */
async function look(id: string, sending: boolean): Promise<"closed" | "open" | "unread"> {
  const pending = pendingOf(id);
  if (!pending) return "closed";
  const { write, key } = pending;
  const { booking, what, claims } = write;
  let stored: Reservation | undefined;
  let taken: string | undefined;
  try {
    stored = await api.getReservation(booking.venueId, booking.id);
    if (claims?.tables.length && !write.done(stored)) {
      const { tables } = await api.floorAt(booking.venueId, claims.now ? undefined : booking);
      taken = tables.find((x) => claims.tables.includes(x.id) && x.occupied && x.reservationId !== booking.id)?.name;
    }
  } catch (err) {
    if (!isApiError(err, "reservation_not_found")) return "unread";
  }
  const now = pendingOf(id);
  if (now?.key !== key) return "closed";
  if (stored && write.done(stored)) {
    drop(id);
    toast.success(t("unsure.confirmed"), { description: what });
    write.onRead(stored);
    return "closed";
  }
  // A send on its way can still be saved, so only the button that would send another asks whether it may.
  if (!sending && now.sending > 0) return "open";
  const where = t("unsure.agenda");
  let why: string | null = null;
  if (taken !== undefined) why = t("unsure.tableTaken", { what, table: taken, where });
  else if (!stored || stored.version !== booking.version) why = t("unsure.changedSince", { what, where });
  if (why === null) return "open";
  drop(id);
  toast.error(why);
  if (stored) write.onRead(stored);
  return "closed";
}

let timer: ReturnType<typeof setInterval> | undefined;

const lookAtAll = () => {
  for (const [id, pending] of Object.entries(useWrites.getState().writes)) if (pending.doubted) void look(id, false);
};

function watch() {
  if (timer !== undefined) return;
  timer = setInterval(lookAtAll, LOOK_MS);
  window.addEventListener("online", lookAtAll);
}

function rest() {
  if (Object.values(useWrites.getState().writes).some((one) => one.doubted)) return;
  clearInterval(timer);
  timer = undefined;
  window.removeEventListener("online", lookAtAll);
}

/** Forgets the writes without a known outcome, for an account that leaves, and returns what to say about them. */
export function leaveBookingWrites(): string[] {
  const left = Object.keys(useWrites.getState().writes).length > 0;
  useWrites.setState({ writes: {} });
  rest();
  return left ? [t("unsure.leftBooking")] : [];
}

export interface Doubt {
  part: BookingWrite["part"];
  action: string;
  again: () => void;
}

/** The writes in doubt of a venue, by booking. */
export function useDoubts(venueId: string): Map<string, Doubt[]> {
  const writes = useWrites((s) => s.writes);
  const doubts = new Map<string, Doubt[]>();
  for (const [id, { write, doubted }] of Object.entries(writes)) {
    if (!doubted || write.booking.venueId !== venueId) continue;
    const list = doubts.get(write.booking.id) ?? [];
    doubts.set(write.booking.id, [...list, { part: write.part, action: write.action, again: () => void sendAgain(id) }]);
  }
  return doubts;
}

/** Names a write and puts on the screens what was read while it was in doubt, the same for every kind of write. */
export function useBookingWriteKit(venueId: string) {
  const queryClient = useQueryClient();
  const tablesText = useTablesText(venueId);
  return {
    name: (booking: Reservation, tables: string[] | undefined, action?: string) =>
      [booking.guest.name, t("common.guests", { count: booking.partySize }), booking.time, tablesText(tables), action]
        .filter(Boolean)
        .join(" · "),
    tablesText,
    onRead: (stored: Reservation) => {
      rememberReservation(queryClient, venueId, stored);
      refreshBookings(queryClient, venueId);
    },
  };
}
