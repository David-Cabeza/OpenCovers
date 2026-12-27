import { ConfirmDialog } from "@/components/confirm-dialog";
import { useT } from "@/i18n";
import type { Reservation } from "@/lib/api";
import { whoBooked } from "@/lib/format";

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
  const describe = (r: Reservation) => {
    const count = r.tables?.length ?? 0;
    return count > 0 ? `${whoBooked(r)} ${t("reservation.noShow.frees", { count })}` : whoBooked(r);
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
