import { useCallback, useEffect, useRef } from "react";
import { statusLabel } from "@/components/agenda/status-badge";
import type { Conflict, Reopened } from "@/hooks/use-reservation-conflict";
import { useT } from "@/i18n";

/** The sentences for a booking that can be edited again. Only what is kept can be saved again. */
const REOPENED: Record<Reopened, ("changed" | "unsaved" | "dietaryGone" | "otherGuest" | "otherGuestEntered")[]> = {
  kept: ["changed"],
  dietaryGone: ["unsaved", "dietaryGone"],
  keptDietaryGone: ["changed", "dietaryGone"],
  otherGuest: ["otherGuest"],
  otherGuestEntered: ["otherGuestEntered"],
};

/**
 * Why a dialog did not save, next to its buttons and read out when it appears. It never holds what was recorded about
 * the guest.
 */
export function ConflictNotice({
  conflict,
  status,
  openedStatus,
  closed,
  id,
  takesFocus = false,
}: {
  conflict: Conflict | null;
  /** The status stored now. */
  status?: string;
  openedStatus?: string;
  /** The stored status no longer takes this dialog's changes. */
  closed: boolean;
  id?: string;
  /** For a dialog whose Save keeps the focus: the message is read before anything else is saved. */
  takesFocus?: boolean;
}) {
  const t = useT();
  const alert = useRef<HTMLParagraphElement>(null);
  // As it is put on the page, which is also when Save works again, and not in an effect, which comes later.
  const shown = useCallback(
    (text: HTMLParagraphElement | null) => {
      alert.current = text;
      if (takesFocus) text?.focus({ preventScroll: true });
    },
    [takesFocus],
  );
  // What the refusal adds above can push it off a short screen. Centred, the buttons under it show too.
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
    useEffect(() => {
    if (conflict) alert.current?.scrollIntoView?.({ block: "center" });
  }, [conflict]);
  if (!conflict) return null;
  if (conflict.kind === "deleted") {
    return (
      <p ref={shown} role="status" tabIndex={-1} className="rounded-lg border px-3 py-2 text-sm font-medium">
        {t("dietary.deleted")}
      </p>
    );
  }
  const now = { status: statusLabel(status ?? "") };
  let text: string;
  if (conflict.kind === "reopened") {
    text = REOPENED[conflict.says].map((part) => t(`reservation.conflict.${part}`)).join(" ");
  } else if (conflict.kind !== "changed") {
    text = t(`reservation.conflict.${conflict.kind}`);
  } else if (closed) {
    text = t(conflict.withdrawn ? "reservation.conflict.withdrawnClosed" : "reservation.conflict.closed", now);
  } else {
    text = t(conflict.withdrawn ? "reservation.conflict.withdrawn" : "reservation.conflict.changed");
    if (status !== openedStatus) text = `${text} ${t("reservation.conflict.status", now)}`;
  }
  return (
    <p key={text} ref={shown} id={id} role="alert" tabIndex={takesFocus ? -1 : undefined} className="rounded-lg border-2 border-destructive bg-danger-soft px-3 py-2 text-sm">
      {text}
    </p>
  );
}

/** Under a field that someone else also changed: what is stored, so that saving over it is a choice. */
export function StoredNow({ id, value }: { id?: string; value: string }) {
  const t = useT();
  return (
    <p id={id} className="text-sm font-medium whitespace-pre-line [overflow-wrap:anywhere]">
      {t("reservation.conflict.storedNow", { value })}
    </p>
  );
}
