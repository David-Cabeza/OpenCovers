import { ConfirmDialog } from "@/components/confirm-dialog";
import { useT } from "@/i18n";
import type { Reservation } from "@/lib/api";

/**
 * Asks before a no-show, because it frees the tables for somebody else. Whoever answers closes it at once: waiting for
 * the server, it would come back on its own, over whatever is being done by then.
 */
export function NoShowDialog({
  reservation,
  onConfirm,
  onClose,
}: {
  reservation: Reservation | null;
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
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}
