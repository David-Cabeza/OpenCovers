import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { LateNotice } from "@/components/agenda/late-notice";
import { StatusBadge } from "@/components/agenda/status-badge";
import { BookingTime } from "@/components/booking-time";
import { DietarySummary } from "@/components/dietary/dietary-summary";
import { guestsText } from "@/components/floor/guests-text";
import { Overdue } from "@/components/reservation/overdue";
import { SeatsMissing } from "@/components/reservation/seats-missing";
import { Button } from "@/components/ui/button";
import type { Doubt } from "@/hooks/use-booking-write";
import { useT } from "@/i18n";
import { api, type Reservation } from "@/lib/api";

/** One booking as the room needs it, with what can be done to it now. */
export function ReservationPanel({
  venueId,
  reservation: r,
  tableNames,
  seatsMissing,
  canWrite,
  started,
  saving,
  doubts = [],
  onBack,
  onStatus,
  onTables,
  onEdit,
}: {
  venueId: string;
  reservation: Reservation;
  tableNames: Map<string, string>;
  seatsMissing: number;
  canWrite: boolean;
  /** Its hour has come, so the guest can be missing. */
  started: boolean;
  saving: boolean;
  /** Its changes that nobody knows were saved. */
  doubts?: Doubt[];
  onBack: () => void;
  onStatus: (status: string) => void;
  onTables: () => void;
  onEdit: () => void;
}) {
  const t = useT();
  const guestId = r.guest.guestId;
  const guest = useQuery({
    queryKey: ["guest", venueId, guestId],
    queryFn: () => api.guest(venueId, guestId as string),
    enabled: Boolean(guestId),
  });
  const visits = guest.data?.reservations.filter((x) => x.id !== r.id && x.status === "attended").length ?? 0;
  const live = r.status === "booked" || r.status === "seated";
  const tables = (r.tables ?? []).map((id) => tableNames.get(id) ?? id).join(", ");

  return (
    <div data-slot="service-panel" className="space-y-4 p-4">
      <Button variant="ghost" size="sm" className="-ml-2 min-h-11" onClick={onBack}>
        <ArrowLeftIcon className="size-4" aria-hidden="true" /> {t("service.back")}
      </Button>
      <div>
        <h2 className="font-display text-2xl break-words">{r.guest.name || "—"}</h2>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span className="tabular-nums"><BookingTime reservation={r} /></span>
          <span>{guestsText(r.partySize)}</span>
          <span>{tables || t("service.noTable")}</span>
          <SeatsMissing count={seatsMissing} />
          <StatusBadge status={r.status} />
          <Overdue minutes={r.overdueMinutes} />
        </p>
        {visits > 0 && <p className="mt-1 text-sm">{t("service.visits", { count: visits })}</p>}
      </div>
      {doubts.map((doubt) => (
        <div key={doubt.part} role="status" className="space-y-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2">
          <p className="text-sm font-medium text-warning">{t("unsure.mark", { action: doubt.action })}</p>
          <Button variant="outline" className="h-12 w-full" onClick={doubt.again}>
            {t("unsure.again")}
          </Button>
        </div>
      ))}
      {r.dietary && <DietarySummary dietary={r.dietary} />}
      {r.commentary && <p className="rounded-lg bg-muted px-3 py-2 text-sm break-words whitespace-pre-line">{r.commentary}</p>}
      <LateNotice venueId={venueId} reservation={r} canAcknowledge={canWrite} />
      {r.guest.contact && <p className="text-sm break-all text-muted-foreground">{r.guest.contact}</p>}
      {canWrite && live && (
        <div className="grid grid-cols-2 gap-3">
          <Button className="col-span-2 h-14 text-base" disabled={saving} onClick={() => onStatus(r.status === "booked" ? "seated" : "attended")}>
            {t(r.status === "booked" ? "service.seat" : "service.attended")}
          </Button>
          <Button variant="outline" className="h-12" disabled={saving} onClick={onTables}>
            {t("service.changeTable")}
          </Button>
          <Button variant="outline" className="h-12" disabled={saving} onClick={onEdit}>
            {t("service.edit")}
          </Button>
          {r.status === "booked" && started && (
            <Button variant="ghost" className="col-span-2 h-12 text-destructive" disabled={saving} onClick={() => onStatus("no_show")}>
              {t("service.noShow")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
