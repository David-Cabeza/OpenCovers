import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TriangleAlertIcon, UtensilsIcon } from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";
import { statusLabel, StatusBadge } from "@/components/agenda/status-badge";
import { BookingTime } from "@/components/booking-time";
import { FloorCanvas } from "@/components/floor/floor-canvas";
import { frameZone } from "@/components/floor/floor-zones";
import { useZoneChoice } from "@/components/floor/use-zone-choice";
import { ZonePicker } from "@/components/floor/zone-picker";
import { PageHeader } from "@/components/layout/page-header";
import { canEditSetup, useNavigation } from "@/components/layout/navigation";
import { LoadError } from "@/components/load-error";
import { NightGate } from "@/components/night-gate";
import { AssignTablesDialog } from "@/components/reservation/assign-tables-dialog";
import { EditReservationDialog } from "@/components/reservation/edit-reservation-dialog";
import { WalkInDialog } from "@/components/reservation/walk-in-dialog";
import { StaleNotice } from "@/components/stale-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useAgenda } from "@/hooks/use-agenda";
import { useFloor } from "@/hooks/use-floor";
import { useFloorItems } from "@/hooks/use-floor-items";
import { useStaleMessage } from "@/hooks/use-stale-message";
import type { VenueClock } from "@/hooks/use-venue-clock";
import { useT } from "@/i18n";
import { api, type Reservation } from "@/lib/api";
import { longDate } from "@/lib/date";
import { isAllergyRisk } from "@/lib/dietary";
import { errorMessage, isApiError } from "@/lib/error-message";
import { refreshBookings, rememberReservation } from "@/lib/reservation-cache";
import { byStart, matches, type ServiceFilter } from "@/lib/service";
import { ReservationPanel } from "./reservation-panel";

export function ServiceView({ venueId }: { venueId: string }) {
  return <NightGate venueId={venueId}>{(clock) => <Service venueId={venueId} clock={clock} />}</NightGate>;
}

type Selection = { kind: "reservation"; id: string } | { kind: "table"; id: string } | null;

function Service({ venueId, clock }: { venueId: string; clock: VenueClock }) {
  const t = useT();
  const { tonight, readNow, assumed } = clock;
  const by = assumed ? "date" : "night";
  const day = assumed ? readNow().date : tonight;
  const canWrite = canEditSetup(useNavigation()?.role);
  const queryClient = useQueryClient();
  const agenda = useAgenda(venueId, day, { live: true });
  const floor = useFloor(venueId, by, day, null, readNow);
  const floorItems = useFloorItems(venueId, { live: true });
  const staleMessage = useStaleMessage([agenda, floor, floorItems]);

  const [filter, setFilter] = useState<ServiceFilter>("upcoming");
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<Selection>(null);
  const [assigning, setAssigning] = useState<Reservation | null>(null);
  const [editing, setEditing] = useState<Reservation | null>(null);
  const [walkInTable, setWalkInTable] = useState<{ id: string; name: string } | null>(null);

  // The agenda is read again every few seconds, which is what moves these on with the clock.
  const now = readNow();
  const reservations = [...(agenda.data?.reservations ?? [])].sort(byStart);
  const live = reservations.filter((r) => r.status !== "cancelled" && r.status !== "no_show");
  const count = (f: ServiceFilter) => live.filter((r) => matches(r, f, now)).length;
  const query = search.trim().toLocaleLowerCase();
  const listed = live.filter(
    (r) => matches(r, filter, now) && (!query || (r.guest.name ?? "").toLocaleLowerCase().includes(query)),
  );

  const tables = floor.data?.tables ?? [];
  const tableNames = new Map(tables.map((x) => [x.id, x.name]));
  const byId = new Map(live.map((r) => [r.id, r]));
  const marked = tables.map((x) => ({ ...x, dietary: x.reservationId ? byId.get(x.reservationId)?.dietary : undefined }));
  const { zones, zone, setZone } = useZoneChoice("floor", venueId, tables.length > 0 ? marked : undefined, floor.isRefetching);
  const plan = zone ? frameZone(zone.tables, floorItems.data?.items ?? []) : { tables: marked, items: floorItems.data?.items ?? [], frame: undefined };
  const free = tables.filter((x) => !x.occupied).length;

  const reservation = selection?.kind === "reservation" ? byId.get(selection.id) : undefined;
  const table = selection?.kind === "table" ? tables.find((x) => x.id === selection.id) : undefined;
  const nextAtTable = table && live.find((r) => r.status === "booked" && r.tables?.includes(table.id));
  const selected = new Set(reservation?.tables ?? (table ? [table.id] : []));

  function pickTable(id: string) {
    const picked = tables.find((x) => x.id === id);
    if (picked?.reservationId && byId.has(picked.reservationId)) {
      setSelection({ kind: "reservation", id: picked.reservationId });
    } else {
      setSelection({ kind: "table", id });
    }
  }

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.setStatus(venueId, id, status),
    onSuccess: (saved, { status }) => {
      toast.success(t("agenda.statusChanged", { status: statusLabel(status) }));
      rememberReservation(queryClient, venueId, saved);
      refreshBookings(queryClient, venueId);
    },
    onError: (err, { id }) => {
      if (isApiError(err, "table_required")) {
        toast.error(errorMessage(err, t("agenda.assignFirst")));
        setAssigning(byId.get(id) ?? null);
        return;
      }
      toast.error(errorMessage(err, t("agenda.updateFailed")));
    },
  });

  const chips: { filter: ServiceFilter; label: string; value: number }[] = [
    { filter: "late", label: t("service.late", { count: count("late") }), value: count("late") },
    { filter: "soon", label: t("service.soon", { count: count("soon") }), value: count("soon") },
    { filter: "allergy", label: t("service.allergies", { count: count("allergy") }), value: count("allergy") },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("service.title")}
        description={
          <>
            {longDate(day)} · {now.time}
            {floor.data && ` · ${t("service.freeTables", { count: free })}`}
          </>
        }
        actions={
          <div role="group" aria-label={t("service.now")} className="flex flex-wrap items-center gap-2">
            {chips.map((chip) => (
              <Button
                key={chip.filter}
                variant={filter === chip.filter ? "default" : "outline"}
                aria-pressed={filter === chip.filter}
                disabled={chip.value === 0 && filter !== chip.filter}
                className="min-h-11"
                onClick={() => {
                  setFilter(filter === chip.filter ? "upcoming" : chip.filter);
                  setSelection(null);
                }}
              >
                {chip.label}
              </Button>
            ))}
          </div>
        }
      />

      <div className="grid gap-4 md:grid-cols-[minmax(17rem,2fr)_minmax(0,3fr)] md:items-start">
        <section
          aria-label={t("service.listLabel")}
          className="overflow-y-auto rounded-xl border bg-card md:max-h-[calc(100dvh-13rem)] md:min-h-96"
        >
          {reservation ? (
            <ReservationPanel
              venueId={venueId}
              reservation={reservation}
              tableNames={tableNames}
              canWrite={canWrite}
              saving={setStatus.isPending}
              onBack={() => setSelection(null)}
              onStatus={(status) => setStatus.mutate({ id: reservation.id, status })}
              onTables={() => setAssigning(reservation)}
              onEdit={() => setEditing(reservation)}
            />
          ) : table ? (
            <div data-slot="service-panel" className="space-y-3 p-4">
              <Button variant="ghost" size="sm" className="-ml-2 min-h-11" onClick={() => setSelection(null)}>
                {t("service.back")}
              </Button>
              <h2 className="font-display text-2xl">{t("service.free", { table: table.name })}</h2>
              <p className="text-sm text-muted-foreground">
                {nextAtTable
                  ? t("service.freeNext", { name: nextAtTable.guest.name || "—", time: nextAtTable.time })
                  : t("service.freeRest")}
              </p>
              {canWrite && (
                <Button className="min-h-11" onClick={() => setWalkInTable(table)}>
                  {t("service.walkIn")}
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="sticky top-0 z-10 space-y-2 border-b bg-card p-3">
                <div className="flex gap-2">
                  {(["upcoming", "seated", "all"] as const).map((tab) => (
                    <Button
                      key={tab}
                      size="sm"
                      variant={filter === tab ? "default" : "outline"}
                      aria-pressed={filter === tab}
                      className="min-h-11 flex-1"
                      onClick={() => setFilter(tab)}
                    >
                      {t(`service.tab.${tab}`)}
                    </Button>
                  ))}
                </div>
                <Input type="search" aria-label={t("service.search")} placeholder={t("service.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              {agenda.isPending ? (
                <Loading className="p-3"><Skeleton className="h-48 w-full" /></Loading>
              ) : agenda.isError && !agenda.data ? (
                <LoadError what={t("service.listLabel")} error={agenda.error} retrying={agenda.isRefetching} onRetry={() => void agenda.refetch()} />
              ) : listed.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">{t("service.none")}</p>
              ) : (
                <ul className="divide-y">
                  {listed.map((r) => (
                    <li key={r.id}>
                      <Row reservation={r} tableNames={tableNames} onSelect={() => setSelection({ kind: "reservation", id: r.id })} />
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>

        <div className="min-w-0 space-y-3">
          {zones.length > 1 && (
            <ZonePicker
              options={[null, ...zones].map((z) => {
                const list = z?.tables ?? marked;
                return {
                  zone: z?.zone ?? null,
                  occupied: list.filter((x) => x.occupied).length,
                  total: list.length,
                  allergyRisk: z !== null && list.some((x) => x.occupied && x.dietary && isAllergyRisk(x.dietary)),
                };
              })}
              selected={zone?.zone ?? null}
              onSelect={setZone}
            />
          )}
          {floor.isPending ? (
            <Loading><Skeleton className="h-96 w-full" /></Loading>
          ) : floor.isError && !floor.data ? (
            <LoadError what={t("floor.loadWhat")} error={floor.error} retrying={floor.isRefetching} onRetry={() => void floor.refetch()} />
          ) : (
            <FloorCanvas
              key={zone ? `zone:${zone.zone}` : "all"}
              tables={plan.tables}
              items={plan.items}
              frame={plan.frame}
              tableNames={Object.fromEntries(tableNames)}
              mode="view"
              onSelect={pickTable}
              selected={selected}
            />
          )}
        </div>
      </div>

      <AssignTablesDialog venueId={venueId} reservation={assigning} onOpenChange={(open) => !open && setAssigning(null)} />
      <EditReservationDialog venueId={venueId} reservation={editing} onOpenChange={(open) => !open && setEditing(null)} />
      <WalkInDialog
        venueId={venueId}
        open={walkInTable !== null}
        onOpenChange={(open) => !open && setWalkInTable(null)}
        tableId={walkInTable?.id}
        tableName={walkInTable?.name}
      />
      <StaleNotice message={staleMessage} />
    </div>
  );
}

/** A line of the list. An allergy shows only as a mark: the screen can be read from the room. */
function Row({ reservation: r, tableNames, onSelect }: { reservation: Reservation; tableNames: Map<string, string>; onSelect: () => void }) {
  const t = useT();
  const risk = r.dietary ? isAllergyRisk(r.dietary) : false;
  const Mark = risk ? TriangleAlertIcon : UtensilsIcon;
  return (
    <button
      type="button"
      onClick={onSelect}
      className="grid w-full grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 px-3 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
    >
      <span className="font-display text-lg tabular-nums"><BookingTime reservation={r} /></span>
      <span className="min-w-0">
        <span className="block truncate font-medium">{r.guest.name || "—"}</span>
        <span className="block text-sm text-muted-foreground">
          {t("common.partyOf", { count: r.partySize })} · {(r.tables ?? []).map((id) => tableNames.get(id) ?? id).join(", ") || t("service.noTable")}
        </span>
        {r.commentary && <span className="block truncate text-sm">{r.commentary}</span>}
        {/* Under the name, so a mark never shortens it on a tablet. */}
        {(r.status !== "booked" || !!r.lateMinutes || r.dietary) && (
          <span className="mt-1 flex flex-wrap gap-1.5">
            {r.status !== "booked" && <StatusBadge status={r.status} />}
            {r.status === "booked" && !!r.lateMinutes && (
              <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium">{t("service.lateShort", { minutes: r.lateMinutes })}</span>
            )}
            {r.dietary && (
              <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium", risk ? "border-2 border-destructive bg-danger-soft" : "border border-input")}>
                <Mark className="size-3.5" aria-hidden="true" />
                {t(risk ? "service.allergy" : "service.diet")}
              </span>
            )}
          </span>
        )}
      </span>
    </button>
  );
}
