import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ClipboardCheckIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isOpen, UNCLOSED_NIGHTS } from "@/hooks/use-unclosed-reservations";
import { useStatusChange } from "@/hooks/use-status-change";
import { useT } from "@/i18n";
import { api, type Reservation } from "@/lib/api";
import { longDate } from "@/lib/date";
import { errorMessage, isApiError } from "@/lib/error-message";
import { nightOfReservation as nightOf } from "@/lib/night";
import { refreshBookings, rememberReservation, rereadReservation } from "@/lib/reservation-cache";
import { StatusBadge, statusLabel } from "./status-badge";

type Outcome = "attended" | "no_show";
type Problem = { text: string; needsTable?: boolean };

/** Newest night first, and by time inside a night (the order of the search). */
function byNight(reservations: Reservation[]): [string, Reservation[]][] {
  const nights = new Map<string, Reservation[]>();
  for (const r of reservations) nights.set(nightOf(r), [...(nights.get(nightOf(r)) ?? []), r]);
  return [...nights].sort(([a], [b]) => b.localeCompare(a));
}

/**
 * The notice of reservations from earlier nights that are still open, and the dialog that closes them one by one.
 * The dialog stays mounted without the notice, so it can say that none is left.
 */
export function UnclosedReservations({
  venueId,
  reservations,
  onViewDay,
  focusDayField,
}: {
  venueId: string;
  reservations: Reservation[];
  onViewDay: (date: string) => void;
  /** Where the focus goes when the dialog closes and the notice is not the place to return to. */
  focusDayField: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // Each booking being closed, with the version its last write left. A later one is unlocked: somebody undid the change.
  const [locks, setLocks] = useState<ReadonlyMap<string, number>>(new Map());
  const [problems, setProblems] = useState<Record<string, Problem | undefined>>({});
  // A ref as well as state: a second press can land before the screen draws the first one.
  const inFlight = useRef(new Map<string, number>());
  const { announce } = useStatusChange(venueId);
  const viewingDay = useRef(false);

  const say = (id: string, problem?: Problem) => setProblems((all) => ({ ...all, [id]: problem }));

  const locked = (held: ReadonlyMap<string, number>, r: Reservation) => r.version <= (held.get(r.id) ?? -1);
  const lock = (id: string, version: number | null) => {
    if (version === null) inFlight.current.delete(id);
    else inFlight.current.set(id, version);
    setLocks(new Map(inFlight.current));
  };

  async function close(r: Reservation, outcome: Outcome) {
    const { id, status } = r;
    if (locked(inFlight.current, r)) return;
    lock(id, Infinity);
    say(id);
    const write = async (to: string) => {
      const saved = await api.setStatus(venueId, id, to);
      rememberReservation(queryClient, venueId, saved);
      return saved;
    };
    try {
      // The engine takes `attended` only from `seated`.
      const two = outcome === "attended" && status === "booked";
      if (two) await write("seated");
      const saved = await write(outcome);
      // Undoing the second of two changes would leave it seated, which is not where it was.
      announce(saved, two ? { undoElsewhere: t("agenda.unclosed.undoInAgenda") } : { lateMinutes: r.lateMinutes });
      // Closed, and it can still be on screen for a moment.
      lock(id, saved.version);
    } catch (err) {
      // Whatever failed, the row must show what is stored now: the first of two writes may have gone through.
      const fresh = await rereadReservation(venueId, id);
      if (typeof fresh !== "string") rememberReservation(queryClient, venueId, fresh);
      if (fresh === "gone") toast.error(t("agenda.unclosed.gone"));
      else if (typeof fresh !== "string" && !isOpen(fresh.status)) {
        toast.error(t("agenda.unclosed.alreadyChanged", { status: statusLabel(fresh.status) }));
      } else if (isApiError(err, "table_required")) {
        say(id, { text: t("agenda.unclosed.needsTable"), needsTable: true });
      } else if (isApiError(err, "invalid_transition")) say(id, { text: t("agenda.unclosed.changed") });
      else say(id, { text: errorMessage(err, t("agenda.updateFailed")) });
      lock(id, null);
    } finally {
      refreshBookings(queryClient, venueId);
    }
  }

  const groups = byNight(reservations);
  const ids = groups.flatMap(([, rows]) => rows.map((r) => r.id));

  // When the row that held the focus leaves the list, the focus goes to the row now in its place, not to a button, so
  // that a second Enter does not mark the next guest.
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef<{ id: string; index: number } | null>(null);
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || !list.current || ids.includes(last.id)) return;
    focused.current = null;
    const next = ids[Math.min(last.index, ids.length - 1)];
    list.current.querySelector<HTMLElement>(next ? `[data-unclosed="${next}"]` : "[data-unclosed-empty]")?.focus();
  });

  return (
    <>
      {reservations.length > 0 && (
        <div data-slot="unclosed-notice" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
          <p className="flex min-w-0 items-center gap-2 text-sm">
            <ClipboardCheckIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {t("agenda.unclosed.notice", { count: reservations.length, nights: UNCLOSED_NIGHTS })}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              viewingDay.current = false;
              focused.current = null;
              setProblems({});
              setOpen(true);
            }}
          >
            {t("agenda.unclosed.review")}
          </Button>
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          // Not on a button: the Enter that opened the dialog, pressed again, would close the first reservation for good.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            list.current?.querySelector<HTMLElement>("[data-unclosed]")?.focus();
          }}
          onCloseAutoFocus={(event) => {
            // The notice is gone with the last open reservation, and "go to that day" leaves it behind.
            if (!viewingDay.current && reservations.length > 0) return;
            event.preventDefault();
            focusDayField();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("agenda.unclosed.title")}</DialogTitle>
            <DialogDescription>{t("agenda.unclosed.description", { nights: UNCLOSED_NIGHTS })}</DialogDescription>
          </DialogHeader>
          <div ref={list} className="min-w-0 space-y-4">
            {groups.length === 0 && (
              <p data-unclosed-empty tabIndex={-1} role="status" className="rounded-md py-4 text-center text-sm">
                {t("agenda.unclosed.empty")}
              </p>
            )}
            {groups.map(([night, rows]) => (
              <section key={night} className="space-y-1">
                <h3 className="font-display text-base first-letter:uppercase">{longDate(night)}</h3>
                <ul className="divide-y rounded-lg border">
                  {rows.map((r) => (
                    <UnclosedRow
                      key={r.id}
                      reservation={r}
                      saving={locked(locks, r)}
                      problem={problems[r.id]}
                      onFocus={() => (focused.current = { id: r.id, index: ids.indexOf(r.id) })}
                      onClose={(outcome) => void close(r, outcome)}
                      onViewDay={() => {
                        viewingDay.current = true;
                        setOpen(false);
                        onViewDay(nightOf(r));
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Name, time, size and status only: no contact, and never allergies or diets. */
function UnclosedRow({
  reservation: r,
  saving,
  problem,
  onFocus,
  onClose,
  onViewDay,
}: {
  reservation: Reservation;
  saving: boolean;
  problem?: Problem;
  onFocus: () => void;
  onClose: (outcome: Outcome) => void;
  onViewDay: () => void;
}) {
  const t = useT();
  const summaryId = `unclosed-${r.id}`;
  // `aria-disabled` and not `disabled`, which would drop the focus while the write is on its way.
  const action = (outcome: Outcome, label: string) => (
    <Button
      size="sm"
      variant={outcome === "attended" ? "default" : "outline"}
      className="aria-disabled:opacity-50"
      aria-disabled={saving || undefined}
      aria-describedby={summaryId}
      onClick={() => onClose(outcome)}
    >
      {label}
    </Button>
  );

  return (
    <li
      data-unclosed={r.id}
      tabIndex={-1}
      aria-labelledby={summaryId}
      onFocus={onFocus}
      className="space-y-2 px-3 py-3 outline-none first:rounded-t-lg last:rounded-b-lg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div id={summaryId} className="flex items-start gap-3">
        <span className="font-display text-lg tabular-nums">{r.time}</span>
        <div className="min-w-0 flex-1">
          <p data-guest className="break-words font-medium">
            {r.guest.name || "—"}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("common.partyOf", { count: r.partySize })}
            {r.date !== nightOf(r) && ` · ${t("agenda.unclosed.nextDay", { date: longDate(r.date) })}`}
          </p>
        </div>
        <StatusBadge status={r.status} className="shrink-0" />
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
        {action("attended", t("agenda.unclosed.attended"))}
        {r.status === "booked" && action("no_show", t("common.status.noShow"))}
      </div>
      {problem && (
        <div role="alert" className="space-y-2 text-sm text-destructive">
          <p>{problem.text}</p>
          {problem.needsTable && (
            <Button size="sm" variant="outline" className="text-foreground" onClick={onViewDay}>
              {t("agenda.unclosed.viewDay")}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
