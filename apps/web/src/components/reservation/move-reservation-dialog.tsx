import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { toast } from "sonner";
import { ConflictNotice } from "@/components/reservation/conflict-notice";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useAvailability } from "@/hooks/use-availability";
import { useReservationConflict } from "@/hooks/use-reservation-conflict";
import { useTables } from "@/hooks/use-tables";
import { useVenueConfig } from "@/hooks/use-venue-config";
import { useVenueToday } from "@/hooks/use-venue-today";
import { useT } from "@/i18n";
import { api, type Availability, type Reservation } from "@/lib/api";
import { longDate } from "@/lib/date";
import { apiErrorText, errorMessage, isApiError } from "@/lib/error-message";
import { refreshBookings, rememberReservation } from "@/lib/reservation-cache";

/** What the dialog edits. `time` is null while no time is chosen. */
interface MoveDraft {
  date: string;
  time: string | null;
  zone: string;
  notify: boolean;
}

/** What is sent: only what differs from the booking as last read, and the version read. */
type MoveBody = { version: number; date?: string; time?: string; zone?: string; notifyGuest?: false };

const toDraft = (r: Reservation | null): MoveDraft => ({
  date: r?.date ?? "",
  time: r?.time ?? null,
  zone: r?.zone ?? "",
  notify: true,
});

/** Null when nothing changed. */
function moveBody(stored: Reservation, draft: MoveDraft): MoveBody | null {
  const date = draft.date !== stored.date;
  const time = draft.time !== null && draft.time !== stored.time;
  const zone = draft.zone !== (stored.zone ?? "");
  if (!date && !time && !zone) return null;
  return {
    version: stored.version,
    ...(date && { date: draft.date }),
    ...(time && { time: draft.time as string }),
    ...(zone && { zone: draft.zone }),
    // Alone with `version` it is refused (C87), and a change of zone alone tells the guest nothing.
    ...(!draft.notify && (date || time) && { notifyGuest: false as const }),
  };
}

interface TimeOption {
  time: string;
  free: boolean;
  current: boolean;
}

/**
 * The times to offer. `ownTime` is the booking's time when the day asked about is its own, else null. That time is
 * always offered, whatever the grid says: keeping it is no change of time, and the read holds it to rules that the
 * write does not.
 */
function timeOptions(availability: Availability, ownTime: string | null) {
  const services = Object.entries(availability)
    .filter(([, slots]) => slots.length > 0)
    .map(([name, slots]) => ({
      name,
      options: slots.map((s): TimeOption => ({
        time: s.time,
        free: s.available || s.time === ownTime,
        current: s.time === ownTime,
      })),
    }));
  const all = services.flatMap((s) => s.options);
  // The hours changed since it was booked, so no service offers it any more.
  const orphan: TimeOption | null =
    ownTime !== null && !all.some((o) => o.time === ownTime) ? { time: ownTime, free: true, current: true } : null;
  const free = new Set([...all, ...(orphan ? [orphan] : [])].filter((o) => o.free).map((o) => o.time));
  return { services, orphan, free };
}

/** The refusals after which the times on screen are read again. */
const SLOT_TAKEN = ["no_suitable_table", "slot_taken"];
const SLOT_RULES = [
  "outside_hours",
  "lead_time_violation",
  "beyond_booking_horizon",
  "date_blocked",
  "party_size_too_small",
  "guest_booking_limit",
];

const zoneValue = (zone: string) => `z:${zone}`;

export function MoveReservationDialog({
  venueId,
  reservation,
  onOpenChange,
  onViewDay,
  onCloseAutoFocus,
}: {
  venueId: string;
  reservation: Reservation | null;
  onOpenChange: (open: boolean) => void;
  onViewDay: (date: string) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useT();
  const id = useId();
  const queryClient = useQueryClient();
  const dateField = useRef<HTMLInputElement>(null);
  const zoneField = useRef<HTMLButtonElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);

  // `last` keeps the content in place while the dialog fades out.
  const [{ seen, last }, setSeen] = useState({ seen: reservation, last: reservation });
  const [draft, setDraft] = useState(() => toDraft(reservation));
  /** A chosen time that the day or zone now asked about does not offer. */
  const [dropped, setDropped] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (reservation !== seen) {
    setSeen({ seen: reservation, last: reservation ?? last });
    if (reservation) {
      setDraft(toDraft(reservation));
      setDropped(null);
      setRefusal(null);
    }
  }

  const shown = useRef(reservation);
  const askedAgain = useRef(false);
  useEffect(() => {
    shown.current = reservation;
    askedAgain.current = false;
  }, [reservation]);

  const { base, conflict, reread, clear, gone } = useReservationConflict(venueId, reservation);
  const stored = reservation && base?.id === reservation.id ? base : last;
  const storedZone = stored?.zone ?? "";
  const closed = stored !== null && stored.status !== "booked";
  const isGone = conflict?.kind === "gone";

  const { today } = useVenueToday(venueId);
  const ownDate = draft.date === stored?.date;
  // A booking of a past day keeps its own date. Any other past date is a mistake.
  const past = draft.date !== "" && !ownDate && draft.date < today;
  const asking = reservation !== null && !closed && !isGone && draft.date !== "" && !past;
  const zoneAsked = draft.zone !== storedZone ? draft.zone : undefined;
  const move = { reservationId: stored?.id ?? "", zone: zoneAsked };
  const times = useAvailability(asking ? venueId : null, draft.date, stored?.partySize ?? 0, move);
  const loading = asking && times.isFetching;
  const options =
    asking && times.data && !times.isFetching && !times.isError
      ? timeOptions(times.data.availability, ownDate ? (stored?.time ?? null) : null)
      : null;
  const unoffered = options && draft.time !== null && !options.free.has(draft.time) ? draft.time : null;
  useEffect(() => {
    if (unoffered === null) return;
    setDropped(unoffered);
    setDraft((d) => ({ ...d, time: null }));
  }, [unoffered]);

  const noneFree = options !== null && options.free.size === 0;
  const why = useQuery({
    queryKey: ["availability-explain", venueId, draft.date, stored?.time, stored?.partySize, stored?.id, zoneAsked],
    queryFn: () => api.explainAvailability(venueId, draft.date, stored!.time, stored!.partySize, move),
    enabled: noneFree,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const tables = useTables(reservation ? venueId : null).data?.tables ?? [];
  const zones = [...new Set([...tables.map((table) => table.zone), storedZone].filter(Boolean))];
  const config = useVenueConfig(reservation ? venueId : null);
  const hasEmail = Boolean(stored?.guest.contact?.includes("@"));
  const emailOff = config.data?.notificationsEnabled === false;
  const slotChanged = !ownDate || (draft.time !== null && draft.time !== stored?.time);

  /** Fields nobody touched take what is stored now, and the others keep what was chosen. */
  function rebase(from: Reservation, to: Reservation) {
    setDraft((d) => ({
      ...d,
      date: d.date === from.date ? to.date : d.date,
      time: d.time === from.time ? to.time : d.time,
      zone: d.zone === (from.zone ?? "") ? (to.zone ?? "") : d.zone,
    }));
  }

  // The read of the times refused the booking itself: it is no longer `booked`, or no longer there.
  const readError = times.error ?? why.error;
  const lost = asking && (isApiError(readError, "invalid_transition") || isApiError(readError, "reservation_not_found"));
  useEffect(() => {
    if (!lost || !stored || askedAgain.current) return;
    askedAgain.current = true;
    void reread().then(({ fresh, stillShown }) => {
      if (stillShown && typeof fresh !== "string") rebase(stored, fresh);
    });
  }, [lost]);

  // Centred, the buttons under it show too. Again once the times are back, which move everything below them.
  useEffect(() => {
    if (refusal && !loading) alert.current?.scrollIntoView?.({ block: "center" });
  }, [refusal, loading]);

  function edit(change: Partial<MoveDraft>) {
    setDraft((d) => ({ ...d, ...change }));
    setRefusal(null);
    if (!("notify" in change)) setDropped(null);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!reservation || !stored || draft.time === null) return;
    const body = moveBody(stored, draft);
    // Nothing is written, so close without saying anything was moved.
    if (!body) {
      onOpenChange(false);
      return;
    }
    setSaving(true);
    setRefusal(null);
    clear();
    // A refusal of a dialog already closed has nowhere to show but a toast.
    const say = (text: string) => (shown.current === reservation ? setRefusal(text) : void toast.error(text));
    try {
      const saved = await api.modifyReservation(venueId, reservation.id, body);
      rememberReservation(queryClient, venueId, saved);
      if (body.date !== undefined) {
        // It leaves the day on screen now, not when that day is read again.
        const key = ["agenda", venueId, stored.date];
        queryClient.setQueryData<{ reservations: Reservation[] }>(
          key,
          (day) => day && { reservations: day.reservations.filter((r) => r.id !== saved.id) },
          { updatedAt: queryClient.getQueryState(key)?.dataUpdatedAt },
        );
      }
      refreshBookings(queryClient, venueId);
      const held = (saved.tables ?? []).map((tableId) => tables.find((x) => x.id === tableId)?.name ?? tableId);
      toast.success(t("reservation.move.done"), {
        description: t("reservation.move.doneDetail", {
          date: longDate(saved.date),
          time: saved.time,
          tables: held.join(", ") || t("reservation.move.noTable"),
        }),
        ...(body.date !== undefined && {
          duration: 10_000,
          action: { label: t("reservation.move.viewDay"), onClick: () => onViewDay(saved.date) },
        }),
      });
      if (shown.current === reservation) onOpenChange(false);
    } catch (err) {
      const refused = (codes: string[]) => codes.some((code) => isApiError(err, code));
      if (refused(["reservation_changed", "invalid_transition"])) {
        const { fresh, stillShown } = await reread();
        if (!stillShown) toast.error(t("reservation.conflict.unsaved"));
        else if (typeof fresh !== "string") {
          rebase(stored, fresh);
          setDropped(null);
        }
      } else if (isApiError(err, "reservation_not_found")) gone();
      else if (refused(SLOT_TAKEN)) {
        say(t("reservation.move.slotGone"));
        setDraft((d) => ({ ...d, time: null }));
        void times.refetch();
      } else if (isApiError(err, "party_size_too_large") && draft.zone !== "") {
        say(t("reservation.move.zoneTooSmall"));
        zoneField.current?.focus();
      } else {
        const code = SLOT_RULES.find((c) => isApiError(err, c));
        if (code) {
          say(apiErrorText(code) ?? t("reservation.move.failed"));
          void times.refetch();
        } else toast.error(errorMessage(err, t("reservation.move.failed")));
      }
    } finally {
      setSaving(false);
    }
  }

  const firstReason = why.data?.reasons[0];
  const group = `${id}-time`;
  const timeOption = ({ time, free, current }: TimeOption) => (
    <label key={time} className="relative flex">
      <input
        type="radio"
        name={group}
        value={time}
        checked={draft.time === time}
        disabled={!free}
        onChange={() => edit({ time })}
        aria-label={current ? `${time} ${t("reservation.move.current")}` : time}
        className="peer absolute inset-0 cursor-pointer appearance-none rounded-md disabled:cursor-not-allowed"
      />
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none flex min-h-10 w-full flex-col items-center justify-center rounded-md border px-1 py-1 text-sm font-medium tabular-nums coarse:min-h-11",
          "peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background",
          free
            ? "border-primary/30 text-primary peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground"
            : "border-transparent bg-muted/60 text-muted-foreground line-through",
        )}
      >
        {time}
        {current && <span className="text-center text-[0.625rem] leading-tight font-normal">{t("reservation.move.current")}</span>}
      </span>
    </label>
  );
  const grid = "grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-2";

  return (
    <Dialog open={reservation !== null} onOpenChange={onOpenChange}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dateField.current?.focus();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{t("reservation.move.title")}</DialogTitle>
          <DialogDescription>
            {stored &&
              t(stored.guest.name ? "reservation.move.description" : "reservation.move.descriptionUnnamed", {
                date: longDate(stored.date),
                time: stored.time,
                count: stored.partySize,
                name: stored.guest.name ?? "",
              })}
          </DialogDescription>
        </DialogHeader>

        <form noValidate onSubmit={(event) => void onSubmit(event)} className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`${id}-date`}>{t("reservation.move.date")}</Label>
            <Input
              ref={dateField}
              id={`${id}-date`}
              type="date"
              min={today}
              value={draft.date}
              onChange={(e) => edit({ date: e.target.value })}
              aria-invalid={past || undefined}
              aria-describedby={`${id}-day`}
            />
            <p id={`${id}-day`} aria-live="polite" className={cn("text-sm first-letter:uppercase", past ? "text-destructive" : "text-muted-foreground")}>
              {past ? t("reservation.move.pastDate") : draft.date && longDate(draft.date)}
            </p>
          </div>

          <fieldset className="min-w-0 space-y-3">
            <legend className="mb-2 text-sm font-medium">{t("reservation.move.time")}</legend>
            <p aria-live="polite" className="sr-only">
              {options?.services
                .map((s) => `${s.name}: ${t("reservation.move.freeOf", { free: s.options.filter((o) => o.free).length, total: s.options.length })}`)
                .join(". ")}
            </p>
            <div aria-live="polite" className="space-y-1 text-sm empty:hidden">
              {dropped !== null && draft.time === null && !noneFree && <p>{t("reservation.move.dropped", { time: dropped })}</p>}
              {noneFree && <p>{t("reservation.move.noneFree")}</p>}
              {noneFree && firstReason && <p className="text-muted-foreground">{apiErrorText(firstReason.code)}</p>}
            </div>
            {loading ? (
              <Loading>
                <Skeleton className="h-24 w-full" />
              </Loading>
            ) : asking && times.isError && (!lost || conflict?.kind === "unread") ? (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-destructive">{t("reservation.move.loadFailed")}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void times.refetch()}>
                  {t("common.tryAgain")}
                </Button>
              </div>
            ) : (
              options && (
                <>
                  {options.orphan && <div className={grid}>{timeOption(options.orphan)}</div>}
                  {options.services.map((service, index) => (
                    <div key={service.name} role="group" aria-labelledby={`${id}-service-${index}`} className="space-y-2">
                      <div id={`${id}-service-${index}`} className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <span className="text-sm font-medium first-letter:uppercase">{service.name}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {t("reservation.move.freeOf", {
                            free: service.options.filter((o) => o.free).length,
                            total: service.options.length,
                          })}
                        </span>
                      </div>
                      <div className={grid}>{service.options.map(timeOption)}</div>
                    </div>
                  ))}
                </>
              )
            )}
          </fieldset>

          {zones.length > 0 && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-zone`}>{t("reservation.move.zone")}</Label>
              <Select value={zoneValue(draft.zone)} onValueChange={(value) => edit({ zone: value.slice(2) })}>
                <SelectTrigger ref={zoneField} id={`${id}-zone`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={zoneValue("")}>{t("reservation.move.noZone")}</SelectItem>
                  {zones.map((zone) => (
                    <SelectItem key={zone} value={zoneValue(zone)}>
                      {zone}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {!hasEmail ? (
            <p className="text-sm text-muted-foreground">{t("reservation.move.noEmail")}</p>
          ) : emailOff ? (
            <p className="text-sm text-muted-foreground">{t("reservation.move.emailOff")}</p>
          ) : (
            <div>
              <label className="flex min-h-6 items-center gap-2 text-sm coarse:min-h-11">
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-primary"
                  checked={draft.notify}
                  disabled={!slotChanged}
                  aria-describedby={slotChanged ? undefined : `${id}-notify`}
                  onChange={(e) => edit({ notify: e.target.checked })}
                />
                {t("reservation.move.notify")}
              </label>
              {!slotChanged && (
                <p id={`${id}-notify`} className="text-sm text-muted-foreground">
                  {t("reservation.move.notifySlotOnly")}
                </p>
              )}
            </div>
          )}

          <ConflictNotice conflict={conflict} status={stored?.status} openedStatus={reservation?.status} closed={closed} />
          {refusal && (
            <p ref={alert} role="alert" className="rounded-lg border-2 border-destructive bg-danger-soft px-3 py-2 text-sm">
              {refusal}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving || options === null || draft.time === null || unoffered !== null}>
              {saving ? t("reservation.move.saving") : t("reservation.move.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
