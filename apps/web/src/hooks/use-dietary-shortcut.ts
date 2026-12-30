import { useState } from "react";
import { api, type Reservation } from "@/lib/api";

type Read = { state: "reading" } | { state: "read" } | { state: "failed"; error: unknown };

/** The read of a booking whose dialog is already open, on the copy the screen had. */
export type FreshRead = Read & {
  retry: () => void;
  /** By id, for the line that says which booking it is. */
  tableNames: Record<string, string>;
};

interface Opening {
  /** The read this opening waits for. The answer to any other one changes nothing. */
  asked: symbol;
  reservation: Reservation;
  read: Read;
  tableNames: Record<string, string>;
}

/** The booking whose allergies are being written from outside the agenda, for the edit dialog. */
export function useDietaryShortcut(venueId: string, tableNames: Record<string, string>) {
  const [opening, setOpening] = useState<Opening | null>(null);
  // The plan behind can move to a day that is not read yet, and has no tables until it is.
  const names = { ...opening?.tableNames, ...tableNames };

  /** Opens on `shown` at once, and reads the booking: what is recorded can be newer than the screen. */
  async function open(shown: Reservation) {
    const asked = Symbol();
    const settle = (change: Partial<Opening>) =>
      setOpening((now) => (now?.asked === asked ? { ...now, ...change } : now));
    setOpening({ asked, reservation: shown, read: { state: "reading" }, tableNames: names });
    try {
      settle({ reservation: await api.getReservation(venueId, shown.id), read: { state: "read" } });
    } catch (error) {
      settle({ read: { state: "failed", error } });
    }
  }

  const fresh: FreshRead | undefined = opening
    ? { ...opening.read, retry: () => void open(opening.reservation), tableNames: names }
    : undefined;
  return { reservation: opening?.reservation ?? null, fresh, open, close: () => setOpening(null) };
}
