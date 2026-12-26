import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { toast } from "sonner";
import { ConflictNotice } from "@/components/reservation/conflict-notice";
import { SlotTime } from "@/components/booking-time";
import { DayChangeUnknown } from "@/components/day-change-unknown";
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
import { useAvailability, type NightSlot } from "@/hooks/use-availability";
import { useReservationConflict } from "@/hooks/use-reservation-conflict";
import { useTables } from "@/hooks/use-tables";
import { useVenueConfig } from "@/hooks/use-venue-config";
import type { VenueClock } from "@/hooks/use-venue-clock";
import { useT } from "@/i18n";
import { api, type Reservation } from "@/lib/api";
import { longDate, shiftIso } from "@/lib/date";
import { apiErrorText, errorMessage, isApiError } from "@/lib/error-message";
import { isNextDay, nightOfReservation } from "@/lib/night";
import { refreshBookings, rememberReservation, sameTables } from "@/lib/reservation-cache";

/** A time of a night. `nextDay` when it is after midnight, so on the calendar date after the night's. */
interface Slot {
  time: string;
  nextDay: boolean;
  /** The heading it is checked under. Services can list the same time, and what is sent does not depend on which. */
  service?: string;
}

/** What the dialog edits. `night` and `slot` left out are the booking's own, and `slot` is null while none is chosen. */
interface MoveDraft {
  night?: string;
  slot?: Slot | null;
  zone: string;
  notify: boolean;
}

/** What is sent: only what differs from the booking as last read, and the version read. */
type MoveBody = { version: number; date?: string; time?: string; zone?: string; notifyGuest?: false };

const toDraft = (r: Reservation | null): MoveDraft => ({ zone: r?.zone ?? "", notify: true });

const slotKey = ({ time, nextDay }: Slot) => (nextDay ? `${time}+1` : time);

const ownSlot = (r: Reservation): Slot => ({ time: r.time, nextDay: isNextDay(r), service: r.service });

/** The calendar date of a time of a night, which is what is sent. */
const dateOf = (night: string, nextDay: boolean) => (nextDay ? shiftIso(night, 1) : night);

/** Null when nothing changed. */
function moveBody(stored: Reservation, night: string, slot: Slot, { zone: chosen, notify }: MoveDraft): MoveBody | null {
  const on = dateOf(night, slot.nextDay);
  const date = on !== stored.date;
  const time = slot.time !== stored.time;
  const zone = chosen !== (stored.zone ?? "");
  if (!date && !time && !zone) return null;
  return {
    version: stored.version,
    ...(date && { date: on }),
    ...(time && { time: slot.time }),
    ...(zone && { zone: chosen }),
    // Alone with `version` it is refused (C87), and a change of zone alone tells the guest nothing.
    ...(!notify && (date || time) && { notifyGuest: false as const }),
  };
}

interface TimeOption extends Slot {
  free: boolean;
  current: boolean;
}

/** The grid's times. `own` is the booking's time when the night asked about is its own, else null. */
function timeOptions(grid: [string, NightSlot[]][], own: Slot | null) {
  const isOwn = (s: Slot) => own !== null && slotKey(s) === slotKey(own);
  const services = grid
    .filter(([, slots]) => slots.length > 0)
    .map(([name, slots]) => ({
      name,
      options: slots.map((s): TimeOption => ({
        time: s.time,
        nextDay: s.nextDay,
        free: s.available,
        current: isOwn(s),
      })),
    }));
  const all = services.flatMap((s) => s.options);
  return {
    services,
    /** The booking's own time when no service offers it any more, so the grid says nothing of it. */
    unlisted: own !== null && !all.some(isOwn) ? own : null,
    free: new Set(all.filter((o) => o.free).map(slotKey)),
  };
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

/** A table's name, with its zone when another table has the same name. */
function tableLabel(tables: readonly { id: string; name: string; zone: string }[], id: string): string {
  const table = tables.find((x) => x.id === id);
  if (!table) return id;
  const shared = tables.some((x) => x.id !== id && x.name === table.name);
  return shared && table.zone ? `${table.name} (${table.zone})` : table.name;
}

export function MoveReservationDialog({
  venueId,
  reservation,
  clock: { tonight, dayChangeTime, assumed, retry },
  onOpenChange,
  onViewDay,
  onCloseAutoFocus,
}: {
  venueId: string;
  reservation: Reservation | null;
  clock: VenueClock;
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
      // A save of the booking shown before may still be on its way.
      setSaving(false);
    }
  }

  const shown = useRef(reservation);
  const askedAgain = useRef(false);
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    shown.current = reservation;
    askedAgain.current = false;
  }, [reservation]);

  const { base, conflict, reread, clear, gone } = useReservationConflict(venueId, reservation);
  const stored = reservation && base?.id === reservation.id ? base : last;
  const storedZone = stored?.zone ?? "";
  const closed = stored !== null && stored.status !== "booked";
  const isGone = conflict?.kind === "gone";

  const ownNight = stored ? nightOfReservation(stored) : "";
  const own = stored ? ownSlot(stored) : null;
  const night = draft.night ?? ownNight;
  const slot = draft.slot === undefined ? own : draft.slot;
  const onOwnNight = night === ownNight;

  // A booking of a past night keeps its own. Any other past night is a mistake.
  const past = night !== "" && !onOwnNight && night < tonight;
  const asking = reservation !== null && !closed && !isGone && night !== "" && !past;
  const zoneAsked = draft.zone !== storedZone ? draft.zone : undefined;
  const move = { reservationId: stored?.id ?? "", zone: zoneAsked };
  const times = useAvailability(asking ? venueId : null, night, stored?.partySize ?? 0, dayChangeTime, move);
  const listed =
    asking && times.data && !times.isFetching && !times.isError
      ? timeOptions(times.data, onOwnNight ? own : null)
      : null;
  const unlisted = listed?.unlisted ?? null;

  // Why a night has no free time, and what the grid does not say of a time it leaves out (C92).
  const askedDate = night === "" ? "" : dateOf(night, own?.nextDay ?? false);
  const explain = useQuery({
    // Asked again each time the grid is read again, so the two never speak of different moments.
    queryKey: ["availability-explain", venueId, askedDate, stored?.time, stored?.partySize, stored?.id, zoneAsked, times.dataUpdatedAt],
    queryFn: () => api.explainAvailability(venueId, askedDate, stored!.time, stored!.partySize, move),
    enabled: listed !== null && (unlisted !== null || listed.free.size === 0),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const orphan: TimeOption | null =
    unlisted && explain.data && !explain.isFetching && !explain.isError
      ? { ...unlisted, free: explain.data.available, current: true }
      : null;
  const options =
    listed && (!unlisted || orphan)
      ? { services: listed.services, orphan, free: orphan?.free ? new Set([...listed.free, slotKey(orphan)]) : listed.free }
      : null;
  // With a time left out, the times are not shown until `explain` has answered for it.
  const loading =
    (asking && (times.isFetching || (times.isPending && !times.isError))) || (unlisted !== null && explain.isFetching);
  const readFailed = (asking && times.isError) || (unlisted !== null && explain.isError);
  const unoffered = options && slot && !options.free.has(slotKey(slot)) ? slot.time : null;
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (unoffered === null) return;
    setDropped(unoffered);
    setDraft((d) => ({ ...d, slot: null }));
  }, [unoffered]);

  const noneFree = options !== null && options.free.size === 0;
  // The booking's own time on its own night in another zone: only that zone's tables can refuse it (C92).
  const ownTakenInZone = Boolean(zoneAsked) && onOwnNight && dropped === stored?.time;

  const tables = useTables(reservation ? venueId : null).data?.tables ?? [];
  const zones = [...new Set([...tables.map((table) => table.zone), storedZone].filter(Boolean))];
  const config = useVenueConfig(reservation ? venueId : null);
  const hasEmail = Boolean(stored?.guest.contact?.includes("@"));
  const emailOff = config.data?.notificationsEnabled === false;
  const slotChanged =
    slot && stored ? dateOf(night, slot.nextDay) !== stored.date || slot.time !== stored.time : !onOwnNight;

  /** Fields nobody touched take what is stored now, and the others keep what was chosen. */
  function rebase(from: Reservation, to: Reservation) {
    setDraft((d) => {
      const sameNight = d.night === undefined || d.night === nightOfReservation(from);
      // A time is chosen for a night, so on a night the staff changed it is theirs, even if left as it was.
      const sameSlot =
        sameNight && (d.slot === undefined || (d.slot !== null && slotKey(d.slot) === slotKey(ownSlot(from))));
      return {
        ...d,
        night: sameNight ? undefined : d.night,
        slot: sameSlot ? undefined : d.slot,
        zone: d.zone === (from.zone ?? "") ? (to.zone ?? "") : d.zone,
      };
    });
  }

  // The read of the times refused the booking itself: it is no longer `booked`, or no longer there.
  const readError = times.error ?? explain.error;
  const lost = asking && (isApiError(readError, "invalid_transition") || isApiError(readError, "reservation_not_found"));
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (!lost || !stored || askedAgain.current) return;
    askedAgain.current = true;
    void reread().then(({ fresh, stillShown }) => {
      if (stillShown && typeof fresh !== "string") rebase(stored, fresh);
    });
  }, [lost]);

  // Centred, the buttons under it show too. Again once the times are back, which move everything below them.
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
    useEffect(() => {
    if (refusal && !loading) alert.current?.scrollIntoView?.({ block: "center" });
  }, [refusal, loading]);

  const summary = (r: Reservation) =>
    t(r.guest.name ? "reservation.move.description" : "reservation.move.descriptionUnnamed", {
      date: longDate(r.date),
      time: r.time,
      count: r.partySize,
      name: r.guest.name ?? "",
    });

  function edit(change: Partial<MoveDraft>) {
    setDraft((d) => ({ ...d, ...change }));
    setRefusal(null);
    if (!("notify" in change)) setDropped(null);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!reservation || !stored || !slot || assumed) return;
    const body = moveBody(stored, night, slot, draft);
    // Nothing is written, so close without saying anything was moved.
    if (!body) {
      onOpenChange(false);
      return;
    }
    setSaving(true);
    setRefusal(null);
    clear();
    try {
      const saved = await api.modifyReservation(venueId, reservation.id, body);
      // It leaves the night on screen now, not when that night is read again.
      rememberReservation(queryClient, venueId, saved);
      const otherNight = nightOfReservation(saved) !== nightOfReservation(stored);
      refreshBookings(queryClient, venueId);
      const names = (r: Reservation) => (r.tables ?? []).map((tableId) => tableLabel(tables, tableId)).join(", ");
      const [before, now] = [names(stored), names(saved)];
      // The engine picks the table again. When the booking's own is not free at the new time it gives another, or none
      // under an overbooking ceiling.
      const otherTable = before !== "" && !sameTables(stored.tables, saved.tables);
      const said = !otherTable ? now : now ? t("reservation.move.otherTable", { before, now }) : t("reservation.move.lostTable", { before });
      toast.success(t("reservation.move.done"), {
        description: t("reservation.move.doneDetail", {
          date: longDate(saved.date),
          time: saved.time,
          tables: said || t("reservation.move.noTable"),
        }),
        ...((otherNight || otherTable) && { duration: 10_000 }),
        ...(otherNight && {
          action: { label: t("reservation.move.viewDay"), onClick: () => onViewDay(nightOfReservation(saved)) },
        }),
      });
      if (shown.current === reservation) onOpenChange(false);
    } catch (err) {
      const refused = (codes: string[]) => codes.some((code) => isApiError(err, code));
      const zoneAlone = body.zone !== undefined && body.date === undefined && body.time === undefined;
      const tooSmall = isApiError(err, "party_size_too_large") && draft.zone !== "";
      const rule = SLOT_RULES.find((c) => isApiError(err, c));
      /** What the dialog says of a refused slot or zone. Null for any other failure. */
      const why = refused(SLOT_TAKEN)
        ? t(!zoneAlone ? "reservation.move.slotGone" : body.zone ? "reservation.move.zoneFull" : "reservation.noFreeTable")
        : tooSmall
          ? t("reservation.move.zoneTooSmall")
          : rule
            ? (apiErrorText(rule) ?? t("reservation.move.failed"))
            : null;
      // The dialog was closed meanwhile, and may show another booking: a toast that names this one is all there is.
      if (shown.current !== reservation) {
        // The agenda only: reading free times again would redraw the dialog now open.
        void queryClient.invalidateQueries({ queryKey: ["agenda", venueId] });
        const text = refused(["reservation_changed", "invalid_transition"])
          ? t("reservation.conflict.unsaved")
          : isApiError(err, "reservation_not_found")
            ? t("reservation.conflict.gone")
            : (why ?? errorMessage(err, t("reservation.move.failed")));
        toast.error(text, { description: summary(stored) });
        return;
      }
      if (refused(["reservation_changed", "invalid_transition"])) {
        const { fresh, stillShown } = await reread();
        if (!stillShown) toast.error(t("reservation.conflict.unsaved"), { description: summary(stored) });
        else if (typeof fresh !== "string") {
          rebase(stored, fresh);
          setDropped(null);
        }
      } else if (isApiError(err, "reservation_not_found")) gone();
      else if (why === null) toast.error(errorMessage(err, t("reservation.move.failed")));
      else {
        setRefusal(why);
        // A change of zone alone is about the zone: the time stays chosen unless the times read again say otherwise.
        if (tooSmall || (zoneAlone && refused(SLOT_TAKEN))) zoneField.current?.focus();
        else if (refused(SLOT_TAKEN)) setDraft((d) => ({ ...d, slot: null }));
        void times.refetch();
      }
    } finally {
      if (shown.current === reservation) setSaving(false);
    }
  }

  // Only one radio of a group can be checked: the chosen heading's, or the first that lists the time.
  const listedIn = options?.services
    .filter((s) => slot && s.options.some((o) => slotKey(o) === slotKey(slot)))
    .map((s) => s.name);
  const checkedIn = listedIn?.find((name) => name === slot?.service) ?? listedIn?.[0];
  const firstReason = explain.data?.reasons[0];
  const group = `${id}-time`;
  const timeOption = ({ time, nextDay, free, current }: TimeOption, service?: string) => {
    const key = slotKey({ time, nextDay });
    const label = nextDay ? t("availability.nextDayTime", { time }) : time;
    return (
      <label key={key} className="relative flex">
        <input
          type="radio"
          name={group}
          value={key}
          checked={slot !== null && slotKey(slot) === key && service === checkedIn}
          disabled={!free}
          onChange={() => edit({ slot: { time, nextDay, service } })}
          aria-label={current ? `${label} ${t("reservation.move.current")}` : label}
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
          <span>
            <SlotTime time={time} nextDay={nextDay} />
          </span>
          {current && <span className="text-center text-[0.625rem] leading-tight font-normal">{t("reservation.move.current")}</span>}
        </span>
      </label>
    );
  };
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
          <DialogDescription>{stored && summary(stored)}</DialogDescription>
        </DialogHeader>

        <form noValidate onSubmit={(event) => void onSubmit(event)} className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`${id}-date`}>{t("reservation.move.date")}</Label>
            <Input
              ref={dateField}
              id={`${id}-date`}
              type="date"
              min={tonight}
              value={night}
              // A time left as it was is chosen too, from the moment its night changes.
              onChange={(e) => edit({ night: e.target.value, slot })}
              aria-invalid={past || undefined}
              aria-describedby={`${id}-day`}
            />
            <p id={`${id}-day`} aria-live="polite" className={cn("text-sm first-letter:uppercase", past ? "text-destructive" : "text-muted-foreground")}>
              {past
                ? t("reservation.move.pastDate")
                : night &&
                  (slot?.nextDay
                    ? t("reservation.move.dayNextDay", { date: longDate(night), next: longDate(shiftIso(night, 1)) })
                    : longDate(night))}
            </p>
          </div>

          <fieldset className="min-w-0 space-y-3">
            <legend className="mb-2 text-sm font-medium">{t("reservation.move.time")}</legend>
            <p aria-live="polite" className="sr-only">
              {options?.services
                .map((s) => `${s.name}: ${t("reservation.move.freeOf", { free: s.options.filter((o) => o.free).length, total: s.options.length })}`)
                .join(". ")}
            </p>
            {/* In the page while empty, so that its text is read out when it arrives. */}
            <div aria-live="polite" className="space-y-1 text-sm empty:m-0">
              {dropped !== null && slot === null && !noneFree && (
                <p>{t(ownTakenInZone ? "reservation.move.droppedInZone" : "reservation.move.dropped", { time: dropped })}</p>
              )}
              {noneFree && <p>{t("reservation.move.noneFree")}</p>}
              {/* The API's table refusals speak of chosen tables, and say no more than the line above. */}
              {noneFree && firstReason && !SLOT_TAKEN.includes(firstReason.code) && (
                <p className="text-muted-foreground">{apiErrorText(firstReason.code)}</p>
              )}
            </div>
            {loading ? (
              <Loading>
                <Skeleton className="h-24 w-full" />
              </Loading>
            ) : readFailed && (!lost || conflict?.kind === "unread") ? (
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
                      <div className={grid}>{service.options.map((option) => timeOption(option, service.name))}</div>
                    </div>
                  ))}
                  {options.services.some((s) => s.options.some((o) => o.nextDay)) && (
                    <p className="text-sm text-muted-foreground">
                      {t("availability.nextDayNote", { date: longDate(shiftIso(night, 1)) })}
                    </p>
                  )}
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

          {assumed && <DayChangeUnknown onRetry={retry} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving || assumed || options === null || slot === null || unoffered !== null}>
              {saving ? t("reservation.move.saving") : t("reservation.move.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
