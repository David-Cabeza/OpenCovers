import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClockAlertIcon, TriangleAlertIcon, UtensilsIcon } from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";
import { StatusBadge } from "@/components/agenda/status-badge";
import { BookingTime } from "@/components/booking-time";
import { FloorCanvas } from "@/components/floor/floor-canvas";
import { guestsText } from "@/components/floor/guests-text";
import { frameZone } from "@/components/floor/floor-zones";
import { useZoneChoice } from "@/components/floor/use-zone-choice";
import { ZonePicker } from "@/components/floor/zone-picker";
import { PageHeader } from "@/components/layout/page-header";
import { canEditSetup, useNavigation } from "@/components/layout/navigation";
import { LoadError } from "@/components/load-error";
import { NightGate } from "@/components/night-gate";
import { AssignTablesDialog } from "@/components/reservation/assign-tables-dialog";
import { EditReservationDialog } from "@/components/reservation/edit-reservation-dialog";
import { NoShowDialog } from "@/components/reservation/no-show-dialog";
import { Overdue } from "@/components/reservation/overdue";
import { SeatsMissing } from "@/components/reservation/seats-missing";
import { WalkInDialog } from "@/components/reservation/walk-in-dialog";
import { StaleNotice } from "@/components/stale-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useAgenda } from "@/hooks/use-agenda";
import { sendBookingWrite, useBookingWriteKit, useDoubts } from "@/hooks/use-booking-write";
import { useFloor } from "@/hooks/use-floor";
import { useFloorItems } from "@/hooks/use-floor-items";
import { useStatusChange } from "@/hooks/use-status-change";
import { useStaleMessage } from "@/hooks/use-stale-message";
import { useTablesOffTheWeb } from "@/hooks/use-tables-off-the-web";
import type { VenueClock } from "@/hooks/use-venue-clock";
import { useT } from "@/i18n";
import { api, type Reservation } from "@/lib/api";
import { longDate } from "@/lib/date";
import { isAllergyRisk } from "@/lib/dietary";
import { errorMessage, isApiError, isUnknownOutcome } from "@/lib/error-message";
import { refreshBookings, rememberReservation, sameTables } from "@/lib/reservation-cache";
import { bookingSeatsMissing } from "@/lib/seats";
import { byStart, hasStarted, matches, minutesUntil, nextByTable, TABLE_SOON_MINUTES, unannouncedMinutes, type ServiceFilter } from "@/lib/service";
import { ReservationPanel } from "./reservation-panel";
import { SwipeRow } from "./swipe-row";
import { useDragToTable } from "./use-drag-to-table";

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
  const [absent, setAbsent] = useState<Reservation | null>(null);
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
  const upcoming = nextByTable(live);
  const marked = tables.map((x) => {
    const next = x.occupied ? undefined : upcoming.get(x.id);
    const here = x.reservationId ? byId.get(x.reservationId) : undefined;
    return {
      ...x,
      dietary: here?.dietary,
      next: next && { time: next.time, guestName: next.guest.name, soon: minutesUntil(next, now) <= TABLE_SOON_MINUTES },
      // Only what the engine moves: a booking to arrive or seated.
      dragId: canWrite ? (here && (here.status === "booked" || here.status === "seated") ? here.id : next?.id) : undefined,
    };
  });
  const { zones, zone, setZone } = useZoneChoice("floor", venueId, tables.length > 0 ? marked : undefined, floor.isRefetching);
  const plan = zone ? frameZone(zone.tables, floorItems.data?.items ?? []) : { tables: marked, items: floorItems.data?.items ?? [], frame: undefined };
  const free = tables.filter((x) => !x.occupied).length;
  const offTheWeb = useTablesOffTheWeb(venueId, floor.data?.tables, agenda.data?.reservations, now).length;

  const table = selection?.kind === "table" ? tables.find((x) => x.id === selection.id) : undefined;
  // The plan can hold a table for a party of the night before or after, which tonight's list does not have.
  const holderId = table?.occupied ? table.reservationId : undefined;
  const holder = useQuery({
    queryKey: ["reservation", venueId, holderId],
    queryFn: () => api.getReservation(venueId, holderId as string),
    enabled: holderId !== undefined && !byId.has(holderId),
    retry: false,
  });
  const reservation =
    selection?.kind === "reservation" ? byId.get(selection.id) : holderId ? (byId.get(holderId) ?? holder.data) : undefined;
  const nextAtTable = table && live.find((r) => r.status === "booked" && r.tables?.includes(table.id));
  // The list and the plan point at each other: what is under the mouse or the finger, or else what is open.
  const [hover, setHover] = useState<{ reservation?: string; table?: string } | null>(null);

  const { name, tablesText, onRead } = useBookingWriteKit(venueId);
  const doubts = useDoubts(venueId);
  const move = useMutation({
    networkMode: "always",
    mutationFn: ({ r, tableId }: { r: Reservation; tableId: string }): Promise<Reservation> =>
      sendBookingWrite({
        booking: r,
        part: "tables",
        request: tableId,
        action: tablesText([tableId]) || t("service.changeTable"),
        what: name(r, [tableId]),
        claims: { tables: [tableId], now: r.status === "seated" },
        send: (key) => api.modifyReservation(r.venueId, r.id, { tables: [tableId], version: r.version }, key),
        done: (stored) => sameTables(stored.tables, [tableId]),
        again: () => move.mutate({ r, tableId }),
        onRead,
      }),
    onSuccess: (saved, { r, tableId }) => {
      toast.success(t("service.moved", { name: r.guest.name || "—", table: tableNames.get(tableId) ?? tableId }));
      rememberReservation(queryClient, venueId, saved);
      refreshBookings(queryClient, venueId);
    },
    onError: (err) => {
      if (isUnknownOutcome(err)) return refreshBookings(queryClient, venueId);
      if (isApiError(err, "party_size_too_large")) toast.error(t("floor.moveRefused.seats"), { duration: 10_000 });
      else toast.error(errorMessage(err, t("floor.moveFailed")), { duration: 10_000 });
      refreshBookings(queryClient, venueId);
    },
  });

  const drag = useDragToTable({
    label: (id) => byId.get(id)?.guest.name || "—",
    onDrop: (id, tableId) => {
      const r = byId.get(id);
      if (r && !r.tables?.includes(tableId)) move.mutate({ r, tableId });
    },
  });

  const hoveredReservation = hover?.reservation ? byId.get(hover.reservation) : undefined;
  const hoveredTable = hover?.table ? marked.find((x) => x.id === hover.table) : undefined;
  const atHovered = hoveredTable && (hoveredTable.reservationId ? byId.get(hoveredTable.reservationId) : upcoming.get(hoveredTable.id));
  const selected = new Set([
    ...(hoveredReservation?.tables ?? (hover?.table ? [hover.table] : (reservation?.tables ?? (table ? [table.id] : [])))),
    ...(drag.dragging?.over ? [drag.dragging.over] : []),
  ]);

  // The plan takes what is left of the screen under the header, so no table is below the fold.
  const planBox = useRef<HTMLDivElement>(null);
  const [planHeight, setPlanHeight] = useState<number>();
  const planReady = Boolean(floor.data);
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    const measure = () => {
      const top = planBox.current?.getBoundingClientRect().top;
      if (top !== undefined) setPlanHeight(Math.max(320, window.innerHeight - (top + window.scrollY) - 72));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [planReady, zones.length, offTheWeb > 0]);

  function pickTable(id: string) {
    const picked = tables.find((x) => x.id === id);
    if (picked?.reservationId && byId.has(picked.reservationId)) {
      setSelection({ kind: "reservation", id: picked.reservationId });
    } else {
      setSelection({ kind: "table", id });
    }
  }

  const { change, savingId } = useStatusChange(venueId, setAssigning);
  const setStatus = (r: Reservation, status: string) =>
    status === "no_show" ? setAbsent(r) : change.mutate({ reservation: r, status });

  const chips: { filter: ServiceFilter; label: string; value: number }[] = [
    { filter: "late", label: t("service.late", { count: count("late") }), value: count("late") },
    { filter: "unannounced", label: t("service.unannounced", { count: count("unannounced") }), value: count("unannounced") },
    { filter: "soon", label: t("service.soon", { count: count("soon") }), value: count("soon") },
    { filter: "overdue", label: t("service.overdue", { count: count("overdue") }), value: count("overdue") },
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

      {/* Always mounted, so that a screen reader reads out what comes into it. */}
      <div role="status">
        {offTheWeb > 0 && (
          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-2 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-left text-sm font-medium text-warning focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:w-auto"
            onClick={() => {
              setFilter("overdue");
              setSelection(null);
            }}
          >
            <ClockAlertIcon className="size-4 shrink-0" aria-hidden="true" />
            {t("service.offTheWeb", { count: offTheWeb })}
          </button>
        )}
      </div>

      <div
        {...drag.handlers}
        className="grid gap-4 md:grid-cols-[minmax(17rem,2fr)_minmax(0,3fr)] md:items-start">
        <section
          aria-label={t("service.listLabel")}
          className="overflow-y-auto rounded-xl border bg-card md:max-h-[calc(100dvh-13rem)] md:min-h-96"
        >
          {reservation ? (
            <ReservationPanel
              venueId={venueId}
              reservation={reservation}
              tableNames={tableNames}
              seatsMissing={bookingSeatsMissing(reservation, tables)}
              canWrite={canWrite}
              started={hasStarted(reservation, now)}
              saving={savingId === reservation.id}
              doubts={doubts.get(reservation.id)}
              onBack={() => setSelection(null)}
              onStatus={(status) => setStatus(reservation, status)}
              onTables={() => setAssigning(reservation)}
              onEdit={() => setEditing(reservation)}
            />
          ) : table?.occupied ? (
            <div data-slot="service-panel" className="space-y-3 p-4">
              <Button variant="ghost" size="sm" className="-ml-2 min-h-11" onClick={() => setSelection(null)}>
                {t("service.back")}
              </Button>
              <h2 className="font-display text-2xl">{t("service.taken", { table: table.name })}</h2>
              <p className="text-sm text-muted-foreground">
                {table.guestName || "—"} · {guestsText(table.partySize)}
              </p>
              {holder.isError && (
                <LoadError compact title={t("floor.card.loadFailed")} error={holder.error} retrying={holder.isRefetching} onRetry={() => void holder.refetch()} />
              )}
            </div>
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
              <div className="sticky top-0 z-20 space-y-2 border-b bg-card p-3">
                <div className="flex gap-2">
                  {(["upcoming", "seated", "all"] as const).map((tab) => (
                    <Button
                      key={tab}
                      variant={filter === tab ? "default" : "outline"}
                      aria-pressed={filter === tab}
                      className="h-12 flex-1"
                      onClick={() => setFilter(tab)}
                    >
                      {t(`service.tab.${tab}`)}
                    </Button>
                  ))}
                </div>
                {canWrite && <p className="text-xs text-muted-foreground">{t("service.dragHint")}</p>}
                <Input type="search" className="h-12" aria-label={t("service.search")} placeholder={t("service.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              {agenda.isPending ? (
                <Loading className="p-3"><Skeleton className="h-48 w-full" /></Loading>
              ) : agenda.isError && !agenda.data ? (
                <LoadError what={t("service.listLabel")} error={agenda.error} retrying={agenda.isRefetching} onRetry={() => void agenda.refetch()} />
              ) : listed.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">{t("service.none")}</p>
              ) : (
                <ul className="divide-y">
                  {listed.map((r) => {
                    const movable = canWrite && (r.status === "booked" || r.status === "seated");
                    const status = r.status === "booked" ? "seated" : "attended";
                    return (
                      <li
                        key={r.id}
                        data-drag-reservation={movable ? r.id : undefined}
                        className={cn("select-none [-webkit-touch-callout:none]", hoveredTable && atHovered?.id === r.id && "bg-accent")}
                        onPointerEnter={(e) => e.pointerType === "mouse" && setHover({ reservation: r.id })}
                        onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
                      >
                        <SwipeRow
                          start={movable ? [{ label: t(r.status === "booked" ? "service.seat" : "service.attended"), tone: "primary", onPick: () => setStatus(r, status) }] : []}
                          end={
                            movable
                              ? [
                                  { label: t("service.rowTable"), tone: "neutral", onPick: () => setAssigning(r) },
                                  ...(r.status === "booked" && hasStarted(r, now) ? [{ label: t("service.noShow"), tone: "danger" as const, onPick: () => setStatus(r, "no_show") }] : []),
                                ]
                              : []
                          }
                        >
                          <Row reservation={r} waited={unannouncedMinutes(r, now)} unsure={doubts.has(r.id)} tableNames={tableNames} seatsMissing={bookingSeatsMissing(r, tables)} onSelect={() => setSelection({ kind: "reservation", id: r.id })} />
                        </SwipeRow>
                      </li>
                    );
                  })}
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
            <div ref={planBox} className="relative">
            {hoveredTable && (
              <div data-slot="table-preview" aria-hidden="true" className="pointer-events-none absolute inset-x-2 top-2 z-20 rounded-lg border bg-popover px-3 py-2 text-sm shadow-md">
                <span className="font-semibold">{hoveredTable.name}</span>
                {atHovered ? (
                  <>
                    {" · "}{atHovered.time} · {atHovered.guest.name || "—"} · {t("common.partyOf", { count: atHovered.partySize })}
                    {atHovered.commentary && <span className="block truncate text-muted-foreground">{atHovered.commentary}</span>}
                  </>
                ) : hoveredTable.occupied ? (
                  <> · {hoveredTable.guestName || "—"} · {guestsText(hoveredTable.partySize)}</>
                ) : (
                  <span className="text-muted-foreground"> · {t("service.freeRest")}</span>
                )}
              </div>
            )}
            <FloorCanvas
              key={zone ? `zone:${zone.zone}` : "all"}
              tables={plan.tables}
              items={plan.items}
              frame={plan.frame}
              tableNames={Object.fromEntries(tableNames)}
              mode="view"
              onSelect={pickTable}
              selected={selected}
              onHover={(id) => setHover(id ? { table: id } : null)}
              fitHeight={planHeight}
            />
            </div>
          )}
        </div>
      </div>

      <AssignTablesDialog venueId={venueId} reservation={assigning} onOpenChange={(open) => !open && setAssigning(null)} />
      <NoShowDialog
        reservation={absent}
        onConfirm={() => {
          setAbsent(null);
          if (absent) change.mutate({ reservation: absent, status: "no_show" });
        }}
        onClose={() => setAbsent(null)}
      />
      <EditReservationDialog venueId={venueId} reservation={editing} onOpenChange={(open) => !open && setEditing(null)} />
      <WalkInDialog
        venueId={venueId}
        open={walkInTable !== null}
        onOpenChange={(open) => !open && setWalkInTable(null)}
        tableId={walkInTable?.id}
        tableName={walkInTable?.name}
      />
      {drag.dragging && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-[140%] rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground shadow-xl"
          style={{ left: drag.dragging.x, top: drag.dragging.y }}
        >
          {drag.dragging.label}
        </div>
      )}
      <StaleNotice message={staleMessage} />
    </div>
  );
}

/** A line of the list. An allergy shows only as a mark: the screen can be read from the room. */
function Row({ reservation: r, waited, unsure, tableNames, seatsMissing, onSelect }: { reservation: Reservation; waited: number | null; unsure: boolean; tableNames: Map<string, string>; seatsMissing: number; onSelect: () => void }) {
  const t = useT();
  const risk = r.dietary ? isAllergyRisk(r.dietary) : false;
  const Mark = risk ? TriangleAlertIcon : UtensilsIcon;
  return (
    <button
      type="button"
      onClick={onSelect}
      className="grid w-full grid-cols-[3.5rem_minmax(0,1fr)] min-h-[4.5rem] gap-x-3 px-3 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
    >
      <span className="font-display text-lg tabular-nums"><BookingTime reservation={r} /></span>
      <span className="min-w-0">
        <span className="block truncate font-medium">{r.guest.name || "—"}</span>
        <span className="block text-sm text-muted-foreground">
          {t("common.partyOf", { count: r.partySize })} · {(r.tables ?? []).map((id) => tableNames.get(id) ?? id).join(", ") || t("service.noTable")}
        </span>
        {r.commentary && <span className="block truncate text-sm">{r.commentary}</span>}
        {/* Under the name, so a mark never shortens it on a tablet. */}
        {(unsure || r.status !== "booked" || !!r.lateMinutes || waited !== null || r.dietary || seatsMissing > 0) && (
          <span className="mt-1 flex flex-wrap gap-1.5">
            {unsure && <span className="rounded-md border border-warning/40 bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning">{t("unsure.badge")}</span>}
            {r.status !== "booked" && <StatusBadge status={r.status} />}
            <Overdue minutes={r.overdueMinutes} />
            <SeatsMissing count={seatsMissing} />
            {r.status === "booked" && !!r.lateMinutes && (
              <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium">{t("service.lateShort", { minutes: r.lateMinutes })}</span>
            )}
            {waited !== null && <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium">{t("service.unannouncedShort", { minutes: waited })}</span>}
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
