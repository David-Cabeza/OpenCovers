import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useUpcomingReservations } from "@/hooks/use-upcoming-reservations";
import { useT } from "@/i18n";
import { mediumDate } from "@/lib/date";

const LISTED = 5;

export type Removal = { kind: "tables"; id: string } | { kind: "services"; name: string };

/** What removing a table or a service does to the bookings that use it, for the dialog that asks first. */
export function RemovalImpact({ venueId, removal }: { venueId: string; removal: Removal }) {
  const t = useT();
  const upcoming = useUpcomingReservations(venueId);
  const { kind } = removal;

  if (upcoming.state !== "known") {
    const counting = upcoming.state === "counting";
    return (
      <div className="space-y-3">
        {/* As tall as the longest answer: the dialog then only shrinks, and Remove never slides under a finger aimed at Keep. */}
        <div role="status" className={counting ? "min-h-76 space-y-3" : "space-y-3"}>
          <p className="text-base font-medium text-foreground">
            {t(counting ? `setup.${kind}.impact.counting` : `setup.${kind}.impact.unknown`)}
          </p>
          <p>{t(`setup.${kind}.impact.unsure`)}</p>
          {counting && <Skeleton className="h-44 w-full" />}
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
  const count = affected.length;
  const alone = affected.filter((r) => r.tables?.length === 1).length;
  const shared = count - alone;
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
              {kind === "tables" && shared !== 0 && <p>{t("setup.tables.impact.shared", { count: shared })}</p>}
              <p>{t(`setup.${kind}.impact.kept`)}</p>
            </div>
            <div>
              <p>{t("setup.impact.next")}</p>
              <ul className="text-foreground tabular-nums">
                {affected.slice(0, LISTED).map((r) => (
                  <li key={r.id}>
                    {mediumDate(r.date)} · {r.time} · {t("common.guests", { count: r.partySize })}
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
