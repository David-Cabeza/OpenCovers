import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { errorMessage, isApiError, isRefusal, isUnknownOutcome } from "@/lib/error-message";

/** A write with no answer after this long says so. It is not given up: that would not undo it. */
export const SLOW_MS = 5_000;

/** Where a write in doubt stands: still waiting, without an answer, or without the dialog that sent it. */
export type Doubt = "slow" | "lost" | "closed";

export interface KeyedWrite<P, T> {
  send: (payload: P, key: string) => Promise<T>;
  /** Names the payload: whose it is, how many, when. */
  what: (payload: P) => string;
  /** The message of a write in doubt. It has to be true, and safe to follow to the letter, in each state. */
  warn: (doubt: Doubt, payload: P) => string;
  /** False when the answer is only of use in the dialog, so nothing is sent again without it. */
  resend?: boolean;
  /** `shown` is false once the dialog that sent it closed: the answer must not touch the one open now. */
  onSaved: (saved: T, payload: P, was: { shown: boolean; doubted: boolean }) => void;
  /** It was not saved, and the dialog that sent it is still open. */
  onRefused: (err: unknown) => void;
  /** It may be saved, so what the screens show is read again. */
  onUnknown: () => void;
}

interface Attempt<P, T> {
  write: KeyedWrite<P, T>;
  payload: P;
  key: string;
  toastId: string;
  inFlight: number;
  /** An answer to this key got lost, and nothing since has said whether it was saved. */
  lost: boolean;
  doubted: boolean;
  saved: boolean;
}

/** One opening of the dialog. */
interface Opening<P, T> {
  open: boolean;
  attempts: Map<string, Attempt<P, T>>;
}

/**
 * The write of a dialog, under one `Idempotency-Key` for each payload while the dialog stays open: the same details
 * sent again after a lost answer replay the first write, and changed details are a new one.
 *
 * Closing the dialog ends that: the same details typed again are another write, because two equal walk-ins are normal.
 * The write in doubt lives on in its message, which can send it again under its own key.
 */
export function useKeyedWrite<P, T>(open: boolean, write: KeyedWrite<P, T>) { // i18n-ok
  const opening = useRef<Opening<P, T>>({ open: false, attempts: new Map() });
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const mine: Opening<P, T> = { open, attempts: new Map() };
    opening.current = mine;
    setSending(false);
    return () => {
      mine.open = false;
      for (const attempt of mine.attempts.values()) {
        if (!attempt.lost && attempt.inFlight === 0) continue;
        // A new message, because on a phone the newest covers the rest, and this one now has the only way to send it.
        toast.dismiss(attempt.toastId);
        attempt.toastId = crypto.randomUUID();
        warn(attempt, mine);
      }
    };
  }, [open]);

  const send = async (payload: P): Promise<void> => {
    const mine = opening.current;
    const details = JSON.stringify(payload);
    const attempt: Attempt<P, T> = mine.attempts.get(details) ?? {
      write,
      payload,
      key: crypto.randomUUID(),
      toastId: crypto.randomUUID(),
      inFlight: 0,
      lost: false,
      doubted: false,
      saved: false,
    };
    mine.attempts.set(details, attempt);
    attempt.write = write;
    setSending(true);
    await run(attempt, mine);
    if (mine.open) setSending(false);
  };
  return { send, sending };
}

async function run<P, T>(attempt: Attempt<P, T>, opening: Opening<P, T>): Promise<void> { // i18n-ok
  const { write, payload } = attempt;
  attempt.inFlight++;
  const slow = setTimeout(() => !attempt.saved && warn(attempt, opening), SLOW_MS);
  try {
    const saved = await write.send(payload, attempt.key).finally(() => {
      clearTimeout(slow);
      attempt.inFlight--;
    });
    // Two sends of one key are one write: the first answer has said all there is to say.
    if (attempt.saved) return;
    attempt.saved = true;
    for (const [details, other] of opening.attempts) if (other === attempt) opening.attempts.delete(details);
    toast.dismiss(attempt.toastId);
    write.onSaved(saved, payload, { shown: opening.open, doubted: attempt.doubted });
  } catch (err) {
    if (attempt.saved) return;
    if (isUnknownOutcome(err)) {
      attempt.lost = true;
      warn(attempt, opening);
      write.onUnknown();
      return;
    }
    // The engine looks at the key before it refuses, so an earlier send of it was not saved either. An ended session
    // or a rate limit answers before that and leaves the earlier one in doubt.
    if (isRefusal(err)) attempt.lost = false;
    const inDoubt = attempt.lost || attempt.inFlight > 0;
    if (inDoubt) warn(attempt, opening);
    else toast.dismiss(attempt.toastId);
    // "This one was not saved" is about this send, and reads as if it were about the booking.
    if (inDoubt && isApiError(err, "venue_busy")) return;
    if (inDoubt) toast.error(errorMessage(err, t("errors.api.unknown_outcome")));
    else if (opening.open) write.onRefused(err);
    else toast.error(t("unsure.refused", { what: write.what(payload), reason: errorMessage(err, "") }).trim());
  }
}

function warn<P, T>(attempt: Attempt<P, T>, opening: Opening<P, T>) { // i18n-ok
  const { write, payload, toastId } = attempt;
  attempt.doubted = true;
  const doubt: Doubt = !opening.open ? "closed" : attempt.lost ? "lost" : "slow";
  toast.error(write.warn(doubt, payload), {
    id: toastId,
    position: position(),
    action:
      doubt === "closed" && write.resend !== false
        ? {
            label: t("unsure.again"),
            onClick: (event) => {
              event.preventDefault();
              // The button goes away under the pointer, so no browser event says that it left, and the messages would
              // stay unfolded over the buttons of the screen.
              event.currentTarget.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
              toast.loading(t("unsure.sending", { what: write.what(payload) }), {
                id: toastId,
                position: position(),
                action: undefined,
              });
              void run(attempt, opening);
            },
          }
        : undefined,
  });
}

/**
 * At the left where two messages fit side by side, so that it leaves free the buttons of a dialog. Below that, in the
 * same corner as the rest: two corners would draw one message over the other, and a stack shows the newest.
 */
const position = () => (window.matchMedia?.("(min-width: 760px)").matches ? "bottom-left" : undefined);
