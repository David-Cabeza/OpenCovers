import { ConfirmDialog } from "@/components/confirm-dialog";
import { useT } from "@/i18n";
import type { Reservation } from "@/lib/api";

/** Asks before a no-show, because it frees the tables for somebody else. */
export function NoShowDialog({
  reservation,
  pending,
  onConfirm,
  onClose,
}: {
  reservation: Reservation | null;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const describe = ({ time, partySize, guest, tables = [] }: Reservation) => {
    const party = t("reservation.noShow.party", { count: partySize });
    const who = guest.name
      ? t("reservation.noShow.who", { time, party, name: guest.name })
      : t("reservation.noShow.whoUnnamed", { time, party });
    return tables.length > 0 ? `${who} ${t("reservation.noShow.frees", { count: tables.length })}` : who;
  };
  return (
    <ConfirmDialog
      open={reservation !== null}
      title={t("reservation.noShow.title")}
      description={reservation && describe(reservation)}
      confirmLabel={t("common.status.noShow")}
      keepLabel={t("reservation.noShow.keep")}
      pending={pending}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}
