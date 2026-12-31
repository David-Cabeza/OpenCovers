import { useEffect, useRef, useState } from "react";
import { type Action, type ExternalToast, toast } from "sonner";
import { t } from "@/i18n";
import { errorMessage, isApiError, isRefusal, isUnknownOutcome } from "@/lib/error-message";

/** A write with no answer after this long says so. It is not given up: that would not undo it. */
export const SLOW_MS = 5_000;

/** Where a write in doubt stands: still waiting, without an answer, or without the dialog that sent it. */
export type Doubt = "slow" | "lost" | "closed";

/** Who a write is for, to tell whether two of them may be the same party typed twice. */
export interface Party {
  /** Only writes of one list are compared: a reservation and a walk-in both take a table, a waitlist entry does not. */
  list: "bookings" | "waitlist";
  venueId: string;
  size: number;
  name?: string;
  contact?: string;
}

export interface KeyedWrite<P, T> {
  send: (payload: P, key: string) => Promise<T>;
  /**
   * Names the payload: whose it is, how many, when, at what tables. `at` is when it was first sent, which tells apart
   * two parties without a name. Once saved, as the screens show it.
   */
  what: (payload: P, at: Date, saved?: T) => string;
  /** The message of a write in doubt. It has to be true, and safe to follow to the letter, in each state. */
  warn: (doubt: Doubt, what: string) => string;
  /** Where a person looks up whether it was saved. */
  where: () => string;
  /** What the sign-in screen says when the account leaves with one in doubt. It names nobody. */
  left: () => string;
  /** Null when the answer is only of use in the dialog, so nothing is sent again without it. */
  party: ((payload: P) => Party) | null;
  /** True when the answer is a booking that somebody cancelled after it was saved. */
  cancelled?: (saved: T) => boolean;
  /** What the screens show is read again: it was saved, or it may have been. */
  refresh: () => void;
  /**
   * `shown` is false once the dialog that sent it closed: the answer must not touch the one open now. `told` is true
   * when the person was in doubt and has already been told how it ended.
   */
  onSaved: (saved: T, payload: P, was: { shown: boolean; told: boolean }) => void;
  /** It was not saved, and the dialog that sent it is still open. */
  onRefused: (err: unknown) => void;
}

interface Attempt<P, T> {
  write: KeyedWrite<P, T>;
  payload: P;
  at: Date;
  key: string;
  opening: Opening<P, T>;
  toastId: string;
  /** What its message is doing. A person can take it away. */
  message: "none" | "doubt" | "sending"; // i18n-ok
  inFlight: number;
  /** An answer to this key got lost, and nothing since has said whether it was saved. */
  lost: boolean;
  doubted: boolean;
  saved: boolean;
  /** Names another one, maybe of the same party, that was saved after this one was sent. */
  twin: string | null;
  /** The account that sent it left. Nothing about it is shown any more. */
  gone: boolean;
}

/** One opening of the dialog. */
interface Opening<P, T> {
  open: boolean;
  attempts: Map<string, Attempt<P, T>>;
}

/** Each dialog has its own payload, and what is common to all reads only its party. */
type AnyAttempt = Attempt<any, any>;

// Every write of this tab without a known outcome, whatever dialog sent it.
const unresolved = new Set<AnyAttempt>();

/**
 * The write of a dialog, under one `Idempotency-Key` for each payload while the dialog stays open: the same details
 * sent again after a lost answer replay the first write, and changed details are a new one.
 *
 * Closing the dialog ends that: the same details typed again are another write, because two equal walk-ins are normal.
 * The write in doubt lives on in its message, which offers to send it again under its own key only while that cannot
 * make a second booking of one party: when no other that may be the same (`mayBeSame`) was saved since, or is being
 * sent, or is in doubt too. Otherwise only a person looking at the agenda can tell, and the message says so.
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
        if (!unresolved.has(attempt)) continue;
        // A new message, because on a phone the newest covers the rest, and this one now has the only way to send it.
        toast.dismiss(attempt.toastId);
        attempt.toastId = crypto.randomUUID();
        warn(attempt);
      }
    };
  }, [open]);

  const send = async (payload: P): Promise<void> => {
    const mine = opening.current;
    const details = JSON.stringify(payload);
    const attempt: Attempt<P, T> = mine.attempts.get(details) ?? {
      write,
      payload,
      at: new Date(),
      key: crypto.randomUUID(),
      opening: mine,
      toastId: crypto.randomUUID(),
      message: "none", // i18n-ok
      inFlight: 0,
      lost: false,
      doubted: false,
      saved: false,
      twin: null,
      gone: false,
    };
    mine.attempts.set(details, attempt);
    attempt.write = write;
    setSending(true);
    await run(attempt);
    if (mine.open) setSending(false);
  };
  return { send, sending };
}

/** Forgets the writes without a known outcome, for an account that leaves, and returns what to say about them. */
export function leaveWrites(): string[] {
  const left = new Set<string>();
  for (const attempt of unresolved) {
    attempt.gone = true;
    left.add(attempt.write.left());
  }
  unresolved.clear();
  return [...left];
}

async function run<P, T>(attempt: Attempt<P, T>): Promise<void> { // i18n-ok
  const { write, payload, opening } = attempt;
  attempt.inFlight++;
  unresolved.add(attempt);
  retell(attempt);
  const slow = setTimeout(() => !attempt.saved && !attempt.gone && warn(attempt), SLOW_MS);
  try {
    const saved = await write.send(payload, attempt.key).finally(() => {
      clearTimeout(slow);
      attempt.inFlight--;
    });
    // Two sends of one key are one write: the first answer has said all there is to say.
    if (attempt.saved || attempt.gone) return;
    attempt.saved = true;
    const other = rival(attempt);
    unresolved.delete(attempt);
    for (const [details, one] of opening.attempts) if (one === attempt) opening.attempts.delete(details);
    toast.dismiss(attempt.toastId);
    write.refresh();
    if (write.cancelled?.(saved)) {
      retell(attempt);
      const what = write.what(payload, attempt.at);
      if (other) toast.error(t("unsure.cancelledToo", { what, other: other.what, where: write.where() }));
      else toast.error(t("unsure.cancelledSince", { what }));
      return;
    }
    const name = write.what(payload, attempt.at, saved);
    for (const one of unresolved) if (mayBeSame(one, attempt)) setTwin(one, name);
    const told = attempt.doubted && write.party !== null;
    if (told && other) {
      toast.warning(t("unsure.savedToo", { what: name, other: other.what, where: write.where() }), {
        duration: Infinity,
        position: position(),
      });
    } else if (told) toast.success(t("unsure.confirmed"), { description: name });
    write.onSaved(saved, payload, { shown: opening.open, told });
  } catch (err) {
    if (attempt.saved || attempt.gone) return;
    if (isUnknownOutcome(err)) {
      attempt.lost = true;
      warn(attempt);
      write.refresh();
      return;
    }
    // The engine looks at the key before it refuses, so an earlier send of it was not saved either. An ended session
    // or a rate limit answers before that and leaves the earlier one in doubt.
    if (isRefusal(err)) attempt.lost = false;
    const inDoubt = attempt.lost || attempt.inFlight > 0;
    if (inDoubt) warn(attempt);
    else {
      unresolved.delete(attempt);
      retell(attempt);
      toast.dismiss(attempt.toastId);
    }
    // "This one was not saved" is about this send, and reads as if it were about the booking.
    if (inDoubt && isApiError(err, "venue_busy")) return;
    if (inDoubt) toast.error(errorMessage(err, t("errors.api.unknown_outcome")));
    else if (opening.open) write.onRefused(err);
    else toast.error(t("unsure.refused", { what: write.what(payload, attempt.at), reason: errorMessage(err, "") }).trim());
  }
}

/** Another one that may be the same party: saved since this one was sent, or without a known outcome. */
function rival<P, T>(attempt: Attempt<P, T>): { what: string; saved: boolean } | null { // i18n-ok
  if (attempt.twin !== null) return { what: attempt.twin, saved: true };
  for (const one of unresolved) if (mayBeSame(one, attempt)) return { what: one.write.what(one.payload, one.at), saved: false };
  return null;
}

const words = (text = ""): string[] =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether two writes may be one party typed twice. It errs on the side of yes, which only costs a look at the agenda.
 * Sent from one opening of a dialog, the second is the first one corrected.
 */
function mayBeSame(one: AnyAttempt, other: AnyAttempt): boolean {
  const a: Party | undefined = one.write.party?.(one.payload);
  const b: Party | undefined = other.write.party?.(other.payload);
  if (one === other || !a || !b) return false;
  return one.opening === other.opening || sameParty(a, b);
}

/**
 * They share the contact, or a name written shorter or longer ("Ana", "Ana López"), or, when one has no name, the size.
 * The day, the time and the table do not count: the dialog proposes another time when it is opened later.
 */
function sameParty(a: Party, b: Party): boolean {
  if (a.list !== b.list || a.venueId !== b.venueId) return false;
  const contact = words(a.contact).join("");
  if (contact && contact === words(b.contact).join("")) return true;
  const [short, long] = [words(a.name), words(b.name)].sort((x, y) => x.length - y.length);
  return short.length === 0 ? a.size === b.size : short.every((word) => long.includes(word));
}

/** For a booking saved from anywhere but these dialogs. */
export function savedElsewhere(party: Party, what: string) {
  for (const one of unresolved) {
    const mine: Party | undefined = one.write.party?.(one.payload);
    if (mine && sameParty(mine, party)) setTwin(one, what);
  }
}

function setTwin(one: AnyAttempt, what: string) {
  // A message that a person took away comes back for this, once: the agenda they looked at may not have had it yet.
  const takenAway = one.twin === null && one.doubted && one.message === "none";
  one.twin = what;
  // A new one, because the old may still be on its way out, and would take this with it.
  if (takenAway) one.toastId = crypto.randomUUID();
  if (takenAway || one.message === "doubt") warn(one);
}

/** Tells again the messages that `changed` makes untrue, or true again. */
function retell(changed: AnyAttempt) {
  for (const one of unresolved) if (one.message === "doubt" && mayBeSame(one, changed)) warn(one);
}

function warn<P, T>(attempt: Attempt<P, T>) { // i18n-ok
  const { write, payload, opening } = attempt;
  const what = write.what(payload, attempt.at);
  const other = rival(attempt);
  attempt.doubted = true;
  attempt.message = "doubt";
  if (other) {
    const key = other.saved ? "unsure.twinSaved" : "unsure.twinSent";
    toast.error(t(key, { what, other: other.what, where: write.where() }), place(attempt));
    return;
  }
  const doubt: Doubt = !opening.open ? "closed" : attempt.lost ? "lost" : "slow";
  const again: Action = {
    label: t("unsure.again"),
    onClick: (event) => {
      event.preventDefault();
      attempt.message = "sending";
      toast.loading(t("unsure.sending", { what }), place(attempt));
      void run(attempt);
    },
  };
  toast.error(write.warn(doubt, what), place(attempt, doubt === "closed" && write.party ? again : undefined));
}

const place = (attempt: AnyAttempt, action?: Action): ExternalToast => {
  const id = attempt.toastId;
  const onDismiss = () => {
    if (attempt.toastId === id) attempt.message = "none";
  };
  return { id, position: position(), action, onDismiss };
};

/**
 * At the left where two messages fit side by side, so that it leaves free the buttons of a dialog. Below that, in the
 * same corner as the rest: two corners would draw one message over the other, and a stack shows the newest.
 */
export const position = (): ExternalToast["position"] =>
  window.matchMedia?.("(min-width: 760px)").matches ? "bottom-left" : undefined;
