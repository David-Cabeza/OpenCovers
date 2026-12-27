import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useT } from "@/i18n";
import type { Reservation } from "@/lib/api";
import { whoBooked } from "@/lib/format";

/**
 * Asks before cancelling, because a cancelled reservation cannot be reopened. With the party already seated the visit
 * would be lost from every count, so it says so and offers to mark it as attended.
 */
export function CancelReservationDialog({
  reservation,
  pending,
  onConfirm,
  onAttended,
  onClose,
}: {
  reservation: Reservation | null;
  pending: boolean;
  onConfirm: () => void;
  onAttended: () => void;
  onClose: () => void;
}) {
  const t = useT();
  // What it asked stays on screen while it closes.
  const [asked, setAsked] = useState(reservation);
  if (reservation && reservation !== asked) setAsked(reservation);

  const common = { open: reservation !== null, pending, onConfirm, onClose };
  if (asked?.status === "seated") {
    return (
      <ConfirmDialog
        {...common}
        title={t("reservation.cancel.seated.title")}
        description={
          <div className="space-y-2">
            <p>{whoBooked(asked)}</p>
            <p>{t("reservation.cancel.seated.consequence")}</p>
            <p>{t("reservation.cancel.seated.instead")}</p>
          </div>
        }
        confirmLabel={t("reservation.cancel.confirm")}
        keepLabel={t("reservation.cancel.seated.keep")}
        instead={{ label: t("agenda.action.markAttended"), onPick: onAttended }}
      />
    );
  }
  return (
    <ConfirmDialog
      {...common}
      title={t("reservation.cancel.title")}
      description={
        asked &&
        (asked.guest.name
          ? t("reservation.cancel.description", { time: asked.time, count: asked.partySize, name: asked.guest.name })
          : t("reservation.cancel.descriptionUnnamed", { time: asked.time, count: asked.partySize }))
      }
      confirmLabel={pending ? t("reservation.cancel.cancelling") : t("reservation.cancel.confirm")}
      keepLabel={t("reservation.cancel.keep")}
    />
  );
}
