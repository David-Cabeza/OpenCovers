import { useId, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CalendarPlusIcon,
  MoreHorizontalIcon,
  UsersIcon,
} from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { BookingTime } from "@/components/booking-time";
import { DayNav } from "@/components/day-nav";
import { NightGate } from "@/components/night-gate";
import { PageHeader } from "@/components/layout/page-header";
import { Stat } from "@/components/stat";
import { StatusBadge, statusLabel } from "./status-badge";
import { LateNotice } from "./late-notice";
import { UnclosedReservations } from "./unclosed-reservations";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DietarySummary } from "@/components/dietary/dietary-summary";
import { dietaryList } from "@/components/dietary/dietary-text";
import { canEditSetup, useNavigation } from "@/components/layout/navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { AssignTablesDialog } from "@/components/reservation/assign-tables-dialog";
import { CancelReservationDialog } from "@/components/reservation/cancel-reservation-dialog";
import { EditReservationDialog } from "@/components/reservation/edit-reservation-dialog";
import { MoveReservationDialog } from "@/components/reservation/move-reservation-dialog";
import { NoShowDialog } from "@/components/reservation/no-show-dialog";
import { ReservationTraceDialog } from "@/components/reservation/reservation-trace-dialog";
import { Overdue } from "@/components/reservation/overdue";
import { SeatsMissing } from "@/components/reservation/seats-missing";
import { Pill } from "@/components/pill";
import { NewReservationDialog } from "@/components/reservation/new-reservation-dialog";
import { WalkInDialog } from "@/components/reservation/walk-in-dialog";
import { EmptyState } from "@/components/empty-state";
import { LoadError } from "@/components/load-error";
import { StaleNotice } from "@/components/stale-notice";
import { useAgenda } from "@/hooks/use-agenda";
import { useAvailability } from "@/hooks/use-availability";
import { useDayLabel } from "@/hooks/use-day-label";
import { useStatusChange } from "@/hooks/use-status-change";
import { useStaleMessage } from "@/hooks/use-stale-message";
import { useTables } from "@/hooks/use-tables";
import { useUnclosedReservations } from "@/hooks/use-unclosed-reservations";
import type { VenueClock } from "@/hooks/use-venue-clock";
import { useVenueZone } from "@/hooks/use-venues";
import { useT, type MessageKey } from "@/i18n";
import { api, type Reservation } from "@/lib/api";
import { dateTime, longDate, minutesOf, shiftIso } from "@/lib/date";
import { useDayParam } from "@/lib/day-param";
import type { Dietary } from "@/lib/dietary";
import { errorMessage, isApiError, isUnknownOutcome } from "@/lib/error-message";
import { dateInNight, isNextDay } from "@/lib/night";
import { refreshBookings, rememberReservation, rereadReservation } from "@/lib/reservation-cache";
import { bookingSeatsMissing } from "@/lib/seats";
import { canSit, hasStarted } from "@/lib/service";
import { guestInitials } from "@/lib/format";

/** How the server names a program that wrote with a key: by the key, which says nothing to the people who read it. */
const KEY_LABEL = /^key_[0-9a-f]{12}$/;

type RowAction =
  | { kind: "status"; labelKey: MessageKey; status: string }
  | { kind: "cancel"; labelKey: MessageKey };

function rowActions(status: string, canSeat: boolean, started: boolean): RowAction[] {
  switch (status) {
    case "booked":
      return [
        ...(canSeat ? [{ kind: "status" as const, labelKey: "agenda.action.seat" as const, status: "seated" }] : []),
        ...(started ? [{ kind: "status" as const, labelKey: "common.status.noShow" as const, status: "no_show" }] : []),
        { kind: "cancel", labelKey: "common.cancel" },
      ];
    case "seated":
      return [
        { kind: "status", labelKey: "agenda.action.markAttended", status: "attended" },
        { kind: "cancel", labelKey: "common.cancel" },
      ];
    default:
      return [];
  }
}

function groupByService(reservations: Reservation[]) {
  const groups: { service: string; items: Reservation[] }[] = [];
  for (const r of reservations) {
    const group = groups.find((g) => g.service === r.service);
    if (group) group.items.push(r);
    else groups.push({ service: r.service, items: [r] });
  }
  return groups;
}

/** A cancelled or no-show booking stays in the list and adds nothing to a total. */
function countsInTotals(reservation: Reservation): boolean {
  return ["booked", "seated", "attended"].includes(reservation.status);
}

function covers(reservations: Reservation[]): number {
  return reservations.reduce((n, r) => n + r.partySize, 0);
}

/** The next quarter hour after `now`, e.g. "19:07" gives "19:15". */
function nextQuarterHour(now: string, dayChangeTime: string): string {
  // Past midnight or past the day change the time would name another day, so it stops short of both.
  const last = now < dayChangeTime ? Math.floor((minutesOf(dayChangeTime) - 1) / 15) * 15 : 23 * 60 + 45;
  const total = Math.min(Math.ceil((minutesOf(now) + 1) / 15) * 15, last);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function AgendaView({ venueId }: { venueId: string }) {
  return <NightGate venueId={venueId}>{(clock) => <Agenda venueId={venueId} clock={clock} />}</NightGate>;
}

function Agenda({ venueId, clock }: { venueId: string; clock: VenueClock }) {
  const t = useT();
  const { tonight, dayChangeTime } = clock;
  const pastDayId = useId();
  const page = useRef<HTMLDivElement>(null);
  const [date, setDate] = useDayParam(tonight);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  // Taken when the dialog opens: the screen redraws as it refreshes, and the day can change behind it, but the form
  // must keep the night and the time it showed. `now` is set when that night was the one running.
  const [opened, setOpened] = useState<{ night: string; now: string | null; assumed: boolean }>({
    night: date,
    now: null,
    assumed: false,
  });
  // A night taken under an assumed day change is taken again once the real one is read. The time stays.
  if (opened.assumed && !clock.assumed) {
    setOpened({ night: opened.now === null ? opened.night : clock.readNow().night, now: opened.now, assumed: false });
  }
  const [editing, setEditing] = useState<Reservation | null>(null);
  const [moving, setMoving] = useState<Reservation | null>(null);
  // Kept after the dialog closes: the focus goes back to its row, which a move to another hour may have redrawn.
  const movedId = useRef("");
  const [assigning, setAssigning] = useState<Reservation | null>(null);
  const [cancelling, setCancelling] = useState<Reservation | null>(null);
  const [absent, setAbsent] = useState<Reservation | null>(null);
  const [tracing, setTracing] = useState<Reservation | null>(null);
  const [withdrawing, setWithdrawing] = useState<Reservation | null>(null);
  // Deleting a recorded value needs no config: the server sends one only while it takes them.
  const canWrite = canEditSetup(useNavigation()?.role);
  const queryClient = useQueryClient();
  const zone = useVenueZone(venueId);
  const agenda = useAgenda(venueId, date, { live: true });
  const { data, isPending, isError, error, isRefetching, refetch } = agenda;
  const reservations = data?.reservations ?? [];
  const tables = useTables(venueId, { live: true });
  const { data: tablesData } = tables;
  // Not under an assumed day change: the night still running could be listed, and closed, as an earlier one.
  const unclosed = useUnclosedReservations(venueId, canWrite && !clock.assumed, tonight);
  const staleMessage = useStaleMessage([agenda, tables, unclosed]);
  const tableNames = new Map((tablesData?.tables ?? []).map((table) => [table.id, table.name]));

  // Only asked for while the dialog is open: the first free time of the night is its default.
  const { data: availability } = useAvailability(newOpen ? venueId : null, opened.night, 2, dayChangeTime);
  const label = useDayLabel(venueId, dayChangeTime);
  const isPast = date < tonight;
  const now = clock.readNow();
  // The dialog books a time on the date that time has in its night, so no other time of the grid is a default for it.
  const firstFree = availability
    ?.flatMap(([, slots]) => slots)
    .find((slot) => slot.available && slot.date === dateInNight(opened.night, slot.time, dayChangeTime))?.time;
  const newTime = opened.now ?? firstFree ?? "20:00";

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["agenda", venueId] });
    void queryClient.invalidateQueries({ queryKey: ["availability", venueId] });
    // The floor plan shows the same bookings, and keeps what it loaded for 30 s, so a table would stay taken.
    void queryClient.invalidateQueries({ queryKey: ["floor", venueId] });
  };

  const cancel = useMutation({
    mutationFn: (id: string) => api.cancelReservation(venueId, id),
    onSuccess: (saved) => {
      toast.success(t("agenda.cancelled"));
      rememberReservation(queryClient, venueId, saved);
      invalidate();
    },
    onError: (err) => {
      // The row was of a visit that somebody has closed meanwhile.
      const finished = isApiError(err, "invalid_transition");
      toast.error(finished ? t("agenda.cancelFinished") : errorMessage(err, t("agenda.cancelFailed")));
      if (finished) invalidate();
    },
    onSettled: () => setCancelling(null),
  });

  // Somebody can seat the party while the question is open, and then the question is another.
  const askedToCancel = cancelling && (reservations.find((r) => r.id === cancelling.id && r.status === "seated") ?? cancelling);

  const { change, undo, savingId } = useStatusChange(venueId, setAssigning);

  // A body of `dietary: null` and the version of the row that the question named. The engine takes it on every status, and
  // refuses it if the booking has changed (ADR-0027).
  const withdraw = useMutation({
    // Without this a deletion made with no network is held, says nothing and leaves by itself when the network returns.
    networkMode: "always",
    mutationFn: ({ id, version }: Reservation) => api.modifyReservation(venueId, id, { dietary: null, version }),
    onSuccess: (saved, asked) => {
      toast.success(t("dietary.deleted"));
      rememberReservation(queryClient, venueId, saved);
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["reservation", venueId] });
      withdrawn(asked);
    },
    onError: async (err, asked) => {
      if (!isApiError(err, "reservation_changed")) {
        // It may have been deleted, and then the row says so.
        if (isUnknownOutcome(err)) refreshBookings(queryClient, venueId);
        toast.error(errorMessage(err, t("dietary.deleteFailed")));
        return;
      }
      const fresh = await rereadReservation(venueId, asked.id);
      if (typeof fresh !== "string") rememberReservation(queryClient, venueId, fresh);
      refreshBookings(queryClient, venueId);
      if (typeof fresh !== "string" && !fresh.dietary) toast.success(t("dietary.deleted"));
      else {
        const text = fresh === "gone" ? t("reservation.conflict.gone") : t("dietary.deleteRefused");
        toast.error(text, { id: `refused:${asked.id}`, description: [asked.guest.name, asked.time].filter(Boolean).join(" · ") });
      }
      withdrawn(asked);
    },
  });
  /** Closes the question that was answered, and not one opened since. */
  const withdrawn = (asked: Reservation) => setWithdrawing((open) => (open === asked ? null : open));
  const recordedText = ({ recordedBy, recordedAt }: Dietary) => {
    const when = dateTime(recordedAt, { timeZone: zone(), dateStyle: "long", timeStyle: "short", hourCycle: "h23" });
    if (!recordedBy) return t("dietary.recordedAt", { when });
    return KEY_LABEL.test(recordedBy) ? t("dietary.recordedByProgram", { when }) : t("dietary.recordedBy", { name: recordedBy, when });
  };

  const active = reservations.filter(countsInTotals);
  const needTable = active.filter(
    (r) => ["booked", "seated"].includes(r.status) && (r.tables ?? []).length === 0,
  ).length;
  const groups = groupByService(reservations).map((group) => ({ ...group, counted: group.items.filter(countsInTotals) }));

  return (
    <div ref={page} className="space-y-6">
      <PageHeader
        title={t("agenda.title")}
        description={<span className="first-letter:uppercase">{label(date)}</span>}
        actions={
          <div className="relative flex flex-wrap items-center gap-2">
            <DayNav date={date} today={tonight} onChange={setDate} />
            <Button
              disabled={isPast}
              aria-describedby={isPast ? pastDayId : undefined}
              onClick={() => {
                // The night and the time of one reading: the screen may not have seen the day change yet.
                const now = date === tonight ? clock.readNow() : null;
                setOpened({
                  night: now?.night ?? date,
                  now: now && nextQuarterHour(now.time, dayChangeTime),
                  assumed: clock.assumed,
                });
                setNewOpen(true);
              }}
            >
              {t("reservation.new.title")}
            </Button>
            <Button variant="outline" onClick={() => setWalkInOpen(true)}>
              {t("agenda.walkIn")}
            </Button>
            {isPast && (
              // Visible text, as a disabled button gets no tooltip. From `sm` up it sits in the gap under the header,
              // so the day arrows stay put when the day turns past.
              <p
                id={pastDayId}
                className="w-full text-sm leading-4 text-muted-foreground sm:absolute sm:inset-x-0 sm:top-full sm:mt-1 sm:text-right"
              >
                {t("agenda.pastDay")}
              </p>
            )}
          </div>
        }
      />

      <UnclosedReservations
        venueId={venueId}
        reservations={unclosed.reservations}
        onViewDay={setDate}
        focusDayField={() => page.current?.querySelector<HTMLElement>("input[type=date]")?.focus()}
      />

      {isPending ? (
        <Loading className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-64 w-full" />
        </Loading>
      ) : isError && !data ? (
        <LoadError what={t("agenda.loadWhat")} error={error} retrying={isRefetching} onRetry={() => void refetch()} />
      ) : reservations.length === 0 ? (
        <EmptyState
          icon={CalendarPlusIcon}
          title={t("agenda.empty.title")}
          description={t("agenda.empty.description")}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("agenda.stat.reservations")} value={active.length} />
            <Stat label={t("agenda.stat.covers")} value={covers(active)} />
            <Stat label={t("agenda.stat.seated")} value={active.filter((r) => r.status === "seated").length} />
            <Stat label={t("agenda.stat.needsTable")} value={needTable} tone={needTable > 0 ? "danger" : "default"} />
          </div>

          {groups.map((group) => (
            <section key={group.service} className="space-y-2">
              <div className="flex items-baseline justify-between gap-3 px-1">
                <h2 className="font-display text-lg first-letter:uppercase">{group.service || t("agenda.service")}</h2>
                <span className="text-sm text-muted-foreground tabular-nums">
                  {t("agenda.bookings", { count: group.counted.length })} ·{" "}
                  {t("agenda.covers", { count: covers(group.counted) })}
                </span>
              </div>
              <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                {group.items.map((r) => (
                  <ReservationRow
                    key={r.id}
                    venueId={venueId}
                    canWrite={canWrite}
                    // With the day change unread nobody here knows which day it is for, and the API does.
                    canSeat={clock.assumed || canSit(r, now)}
                    reservation={r}
                    tableNames={tableNames}
                    seatsMissing={bookingSeatsMissing(r, tablesData?.tables ?? [])}
                    started={hasStarted(r, now)}
                    saving={savingId === r.id}
                    onAssign={() => setAssigning(r)}
                    onCancel={() => setCancelling(r)}
                    onStatus={(status) => (status === "no_show" ? setAbsent(r) : change.mutate({ reservation: r, status }))}
                    onUndo={canWrite && r.undoTo ? () => undo(r) : undefined}
                    onEdit={() => setEditing(r)}
                    onMove={
                      canWrite && r.status === "booked"
                        ? () => {
                            movedId.current = r.id;
                            setMoving(r);
                          }
                        : undefined
                    }
                    onTrace={() => setTracing(r)}
                    onWithdraw={canWrite && r.dietary ? () => setWithdrawing(r) : undefined}
                  />
                ))}
              </ul>
            </section>
          ))}
          {reservations.some(isNextDay) && (
            <p className="px-1 text-sm text-muted-foreground">
              {t("availability.nextDayNote", { date: longDate(shiftIso(date, 1)) })}
            </p>
          )}
        </>
      )}

      <NewReservationDialog
        venueId={venueId}
        dayChangeTime={dayChangeTime}
        night={opened.night}
        time={newTime}
        onRetryDayChange={clock.assumed ? clock.retry : undefined}
        partySize={2}
        open={newOpen}
        onOpenChange={setNewOpen}
        timeEditable
      />
      <WalkInDialog venueId={venueId} open={walkInOpen} onOpenChange={setWalkInOpen} />
      <AssignTablesDialog
        venueId={venueId}
        reservation={assigning}
        onOpenChange={(open) => {
          if (!open) setAssigning(null);
        }}
      />
      <CancelReservationDialog
        reservation={askedToCancel}
        pending={cancel.isPending}
        onConfirm={() => askedToCancel && cancel.mutate(askedToCancel.id)}
        onAttended={() => {
          setCancelling(null);
          if (askedToCancel) change.mutate({ reservation: askedToCancel, status: "attended" });
        }}
        onClose={() => setCancelling(null)}
      />
      <NoShowDialog
        reservation={absent}
        onConfirm={() => {
          setAbsent(null);
          if (absent) change.mutate({ reservation: absent, status: "no_show" });
        }}
        onClose={() => setAbsent(null)}
      />
      <EditReservationDialog
        venueId={venueId}
        reservation={editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      />
      <MoveReservationDialog
        venueId={venueId}
        reservation={moving}
        clock={clock}
        onOpenChange={(open) => {
          if (!open) setMoving(null);
        }}
        onViewDay={setDate}
        onCloseAutoFocus={(event) => {
          // The row's menu button, or the day field when the booking left this day.
          const row = page.current?.querySelector<HTMLElement>(`[data-row-actions="${movedId.current}"]`);
          const target = row ?? page.current?.querySelector<HTMLElement>("input[type=date]");
          if (!target) return;
          event.preventDefault();
          target.focus();
          // The day field can be under the phone's sticky bar, where focusing it does not bring it out.
          if (!row) target.scrollIntoView?.({ block: "center" });
        }}
      />
      <ConfirmDialog
        open={withdrawing !== null}
        title={t("dietary.deleteTitle")}
        description={
          <>
            <p>
              {t("dietary.deleteDescription", {
                time: withdrawing?.time ?? "",
                name: withdrawing?.guest.name || t("agenda.rowGuestless"),
                item: withdrawing?.dietary ? dietaryList(t, withdrawing.dietary) : "",
              })}
            </p>
            {withdrawing?.dietary && withdrawing.status === "cancelled" && <p className="mt-2">{recordedText(withdrawing.dietary)}</p>}
          </>
        }
        confirmLabel={t("dietary.delete")}
        pending={withdraw.isPending && withdraw.variables === withdrawing}
        onConfirm={() => withdrawing && withdraw.mutate(withdrawing)}
        onClose={() => setWithdrawing(null)}
      />
      <ReservationTraceDialog
        venueId={venueId}
        reservation={tracing}
        onOpenChange={(open) => {
          if (!open) setTracing(null);
        }}
      />
      <StaleNotice message={staleMessage} />
    </div>
  );
}

function ReservationRow({
  venueId,
  canWrite,
  canSeat,
  started,
  reservation,
  tableNames,
  seatsMissing,
  saving,
  onAssign,
  onCancel,
  onStatus,
  onUndo,
  onEdit,
  onMove,
  onTrace,
  onWithdraw,
}: {
  venueId: string;
  /** Write and admin roles: they can mark a late notice as seen. */
  canWrite: boolean;
  canSeat: boolean;
  /** Its hour has come, so the guest can be missing. */
  started: boolean;
  reservation: Reservation;
  tableNames: Map<string, string>;
  seatsMissing: number;
  /** A status change of this booking is on its way, so its version is about to move. */
  saving: boolean;
  onAssign: () => void;
  onCancel: () => void;
  onStatus: (status: string) => void;
  /** Absent when no status change can be taken back, or the role cannot write. */
  onUndo?: () => void;
  onEdit: () => void;
  /** Absent unless the booking is `booked` and the role can write. */
  onMove?: () => void;
  onTrace: () => void;
  /** Absent when there is nothing recorded to delete, or the role cannot write. */
  onWithdraw?: () => void;
}) {
  const t = useT();
  const actions = rowActions(reservation.status, canSeat, started);
  const canEdit = ["booked", "seated", "attended"].includes(reservation.status);
  const canAssign = ["booked", "seated"].includes(reservation.status);
  const tableIds = reservation.tables ?? [];

  const finished = reservation.status === "cancelled" || reservation.status === "no_show";

  return (
    <li
      data-slot="reservation-row"
      className={cn(
        "grid grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3 transition-colors hover:bg-muted/40 md:grid-cols-[4rem_minmax(0,1fr)_3rem_8rem_8rem_2.25rem] md:gap-x-3 xl:grid-cols-[4rem_minmax(0,1fr)_4.5rem_9rem_8rem_2.25rem] xl:gap-x-4",
        finished && "text-muted-foreground",
      )}
    >
      <div className="font-display text-xl tabular-nums">
        <BookingTime reservation={reservation} />
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <Avatar className="size-9">
          <AvatarFallback className="text-xs">{guestInitials(reservation.guest.name)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span className="line-clamp-2 min-w-0 break-words font-medium md:line-clamp-1" title={reservation.guest.name || undefined}>{reservation.guest.name || "—"}</span>
            {reservation.bookedVia === "widget" && <Pill tone="info" className="shrink-0 py-0.5">{t("agenda.online")}</Pill>}
          </div>
          {reservation.guest.contact && (
            <div className="truncate text-xs text-muted-foreground">{reservation.guest.contact}</div>
          )}
        </div>
      </div>
      <div className="md:order-last">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" data-row-actions={reservation.id} aria-label={t("agenda.rowActionsFor", { time: reservation.time, name: reservation.guest.name || t("agenda.rowGuestless") })}>
              <MoreHorizontalIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {actions.map((action) => (
              <DropdownMenuItem
                key={action.labelKey}
                onSelect={() =>
                  action.kind === "cancel" ? onCancel() : onStatus(action.status)
                }
              >
                {t(action.labelKey)}
              </DropdownMenuItem>
            ))}
            {onUndo && (
              <DropdownMenuItem onSelect={onUndo} disabled={saving}>
                {t("reservation.undo.menu", { status: statusLabel(reservation.status) })}
              </DropdownMenuItem>
            )}
            {onMove && (
              <DropdownMenuItem onSelect={onMove} disabled={saving}>{t("agenda.move")}</DropdownMenuItem>
            )}
            {canAssign && (
              <DropdownMenuItem onSelect={onAssign} disabled={saving}>
                {tableIds.length > 0 ? t("agenda.changeTables") : t("agenda.assignTables")}
              </DropdownMenuItem>
            )}
            {canEdit && (
              <DropdownMenuItem onSelect={onEdit} disabled={saving}>{t("agenda.editDetails")}</DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={onTrace}>{t("agenda.viewTrace")}</DropdownMenuItem>
            {onWithdraw && (
              <DropdownMenuItem variant="destructive" onSelect={onWithdraw}>
                {t("dietary.delete")}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="col-span-3 col-start-1 flex flex-wrap items-center gap-x-3 gap-y-2 pl-[calc(3.5rem+0.75rem)] md:contents">
        <span className="inline-flex items-center gap-1.5 text-sm tabular-nums text-muted-foreground">
          <UsersIcon className="size-4" aria-hidden="true" />
          <span className="sr-only">{t("common.partyOf", { count: reservation.partySize })}</span>
          <span aria-hidden="true">{reservation.partySize}</span>
        </span>
        <span className="text-sm">
          {tableIds.length > 0 ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {tableIds.map((id) => tableNames.get(id) ?? id).join(", ")}
              <SeatsMissing count={seatsMissing} />
            </span>
          ) : canAssign ? (
            <Badge variant="outline" className="border-transparent bg-danger-soft text-destructive">
              {t("agenda.unassigned")}
            </Badge>
          ) : (
            <span className="text-muted-foreground">-</span>
          )}
        </span>
        <StatusBadge status={reservation.status} />
      </div>
      {reservation.status === "booked" && !!reservation.lateMinutes && (
        <LateNotice
          venueId={venueId}
          reservation={reservation}
          canAcknowledge={canWrite}
          // After the menu, as the allergy line below, so the menu stays on the first line.
          className="order-last col-span-3 md:col-span-5 md:col-start-2"
        />
      )}
      {reservation.overdueMinutes != null && (
        <div className="order-last col-span-3 pl-[calc(3.5rem+0.75rem)] md:col-span-5 md:col-start-2 md:pl-0">
          <Overdue minutes={reservation.overdueMinutes} />
        </div>
      )}
      {reservation.dietary && (
        // Last in the row, after the menu that `md:order-last` moves to the end of the first line.
        <DietarySummary dietary={reservation.dietary} className="order-last col-span-3 md:col-span-5 md:col-start-2" />
      )}
    </li>
  );
}
