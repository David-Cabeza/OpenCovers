import { useCallback, useEffect, useRef } from "react";
import { statusLabel } from "@/components/agenda/status-badge";
import type { Conflict, Reopened } from "@/hooks/use-reservation-conflict";
import { type Translate, useT } from "@/i18n";

/** The sentences for a booking that can be edited again. Only what is kept can be saved again. */
const REOPENED: Record<Reopened, ("changed" | "unsaved" | "dietaryGone" | "otherGuest" | "otherGuestEntered")[]> = {
  kept: ["changed"],
  dietaryGone: ["unsaved", "dietaryGone"],
  keptDietaryGone: ["changed", "dietaryGone"],
  otherGuest: ["otherGuest"],
  otherGuestEntered: ["otherGuestEntered"],
};

/** What a refused save says. `closed`: the status stored now no longer takes the changes of the dialog. */
export function conflictText(
  t: Translate,
  conflict: Exclude<Conflict, { kind: "deleted" }>,
  { status, openedStatus, closed }: { status?: string; openedStatus?: string; closed: boolean },
): string {
  const now = { status: statusLabel(status ?? "") };
  if (conflict.kind === "reopened" && closed) {
    const why = t(conflict.says === "dietaryGone" ? "reservation.edit.closed" : "reservation.conflict.closed", now);
    return `${why} ${t("reservation.conflict.dietaryGone")}`;
  }
  if (conflict.kind === "reopened") return REOPENED[conflict.says].map((part) => t(`reservation.conflict.${part}`)).join(" ");
  const refusal = conflict.kind === "gone" ? undefined : conflict.dietary;
  const changedStatus = status === openedStatus ? "" : ` ${t("reservation.conflict.status", now)}`;
  if (refusal?.met && refusal.asked === "deletion" && refusal.alone) return t("reservation.conflict.dietaryDeleted") + changedStatus;
  if (refusal && !refusal.met && !(closed && refusal.asked === "change")) {
    if (!closed && !refusal.alone) return t("reservation.conflict.nothingSaved");
    if (!closed) return t(refusal.asked === "deletion" ? "reservation.conflict.deletionRefused" : "reservation.conflict.dietaryRefused");
    const deletion = t("reservation.conflict.deletionClosed", now);
    return refusal.alone ? deletion : `${t("reservation.conflict.closed", now)} ${deletion}`;
  }
  if (conflict.kind !== "changed") return t(`reservation.conflict.${conflict.kind}`);
  if (closed) return t(conflict.withdrawn ? "reservation.conflict.withdrawnClosed" : "reservation.conflict.closed", now);
  return t(conflict.withdrawn ? "reservation.conflict.withdrawn" : "reservation.conflict.changed") + changedStatus;
}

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
  const text = conflictText(t, conflict, { status, openedStatus, closed });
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
