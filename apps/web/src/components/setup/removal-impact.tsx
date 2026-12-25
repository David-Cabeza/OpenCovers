import { SeatsMissing } from "@/components/reservation/seats-missing";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useUpcomingReservations } from "@/hooks/use-upcoming-reservations";
import { useT } from "@/i18n";
import type { Reservation, Table } from "@/lib/api";
import { mediumDate } from "@/lib/date";
import { bookingSeatsMissing } from "@/lib/seats";

const LISTED = 5;

export type Removal = { kind: "tables"; id: string; tables: Table[] } | { kind: "services"; name: string };

/** What removing a table or a service does to the bookings that use it, for the dialog that asks first. */
export function RemovalImpact({ venueId, removal }: { venueId: string; removal: Removal }) {
  const t = useT();
  const upcoming = useUpcomingReservations(venueId);
  const { kind } = removal;

  if (upcoming.state !== "known") {
    const counting = upcoming.state === "counting";
    return (
      <div className="space-y-3">
        <div role="status" className="space-y-3">
          <p className="text-base font-medium text-foreground">
            {t(counting ? `setup.${kind}.impact.counting` : `setup.${kind}.impact.unknown`)}
          </p>
          <p>{t(`setup.${kind}.impact.unsure`)}</p>
          {counting && <Skeleton className="h-28 w-full" />}
        </div>
        {upcoming.state === "unknown" && (
          <Button type="button" size="sm" variant="outline" onClick={upcoming.retry}>
            {t("setup.impact.retry")}
          </Button>
        )}
        <p>{t(`setup.${kind}.confirmDescription`)}</p>
      </div>
    );
  }

  const affected = upcoming.reservations.filter((r) =>
    removal.kind === "tables" ? r.tables?.includes(removal.id) : r.service === removal.name,
  );
  const left = (r: Reservation) => (removal.kind === "tables" ? (r.tables ?? []).filter((id) => id !== removal.id) : r.tables);
  /** The seats the agenda will say are missing, once the table is gone. */
  const missing = (r: Reservation) => (removal.kind === "tables" ? bookingSeatsMissing({ ...r, tables: left(r) }, removal.tables) : 0);
  const count = affected.length;
  const alone = affected.filter((r) => left(r)?.length === 0).length;
  const short = affected.filter((r) => missing(r) !== 0).length;
  const seated = count - alone - short;
  const more = Math.max(0, count - LISTED);
  return (
    <div className="space-y-3">
      <div role="status" className="space-y-3">
        <p className="text-base font-medium text-foreground">
          {count === 0 ? t(`setup.${kind}.impact.none`) : t(`setup.${kind}.impact.count`, { count })}
        </p>
        {count > 0 && (
          <>
            <div className="text-foreground">
              {kind === "tables" && alone !== 0 && <p>{t("setup.tables.impact.alone", { count: alone })}</p>}
              {kind === "tables" && short !== 0 && <p>{t("setup.tables.impact.short", { count: short })}</p>}
              {kind === "tables" && seated !== 0 && <p>{t("setup.tables.impact.shared", { count: seated })}</p>}
              <p>{t(`setup.${kind}.impact.kept`)}</p>
            </div>
            <div>
              <p>{t("setup.impact.next")}</p>
              <ul className="text-foreground tabular-nums">
                {affected.slice(0, LISTED).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-2">
                    {mediumDate(r.date)} · {r.time} · {t("common.guests", { count: r.partySize })}
                    <SeatsMissing count={missing(r)} />
                  </li>
                ))}
              </ul>
              {more !== 0 && <p>{t("setup.impact.more", { count: more })}</p>}
            </div>
          </>
        )}
      </div>
      <p>{t(`setup.${kind}.confirmDescription`)}</p>
      <p className="text-xs">{t("setup.impact.range", { date: mediumDate(upcoming.lastNight) })}</p>
    </div>
  );
}
