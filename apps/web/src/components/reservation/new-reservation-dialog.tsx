import { errorMessage } from "@/lib/error-message";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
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
import { isTooLong, LimitedTextarea } from "@/components/limited-textarea";
import { DietaryFields, useDietaryForm } from "@/components/dietary/dietary-fields";
import { useAgenda } from "@/hooks/use-agenda";
import { useCanRecordDietary } from "@/hooks/use-can-record-dietary";
import { useKeyedWrite } from "@/hooks/use-keyed-write";
import { useTables, useTablesText } from "@/hooks/use-tables";
import { useT } from "@/i18n";
import { ApiError, api, COMMENTARY_MAX, type CreateReservationBody, type Reservation } from "@/lib/api";
import { longDate, minutesOf, shiftIso } from "@/lib/date";
import { dateInNight, nightOfDateTime } from "@/lib/night";
import { hasZones } from "@/lib/seats";
import { cn } from "cn";

/** The API holds a table this long when the venue sets no turn time; it does not expose the venue's own. */
const HELD_MINUTES = 120;
const DAY_MINUTES = 24 * 60;

/** Minutes from the start of `from` to that time of `date`. */
const minutesFrom = (from: string, date: string, time: string) =>
  ((Date.parse(date) - Date.parse(from)) / 86_400_000) * DAY_MINUTES + minutesOf(time);

interface FormValues {
  partySize: number;
  name: string;
  contact: string;
  commentary: string;
}

type NewReservationDialogProps = {
  venueId: string;
  dayChangeTime: string;
  /** The night being booked. */
  night: string;
  time: string;
  partySize: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Set while a typed time cannot be booked because the day change is unknown. It reads it again. */
  onRetryDayChange?: () => void;
} & (
  | {
      /** Shows a time field, for callers that open the dialog without a chosen slot. */
      timeEditable: true;
      date?: undefined;
    }
  | {
      timeEditable?: false;
      /** The date of the chosen slot, as the API gave it. */
      date: string;
    }
);

export function NewReservationDialog({
  venueId,
  dayChangeTime,
  night,
  date: slotDate,
  time: initialTime,
  partySize,
  open,
  onOpenChange,
  timeEditable = false,
  onRetryDayChange,
}: NewReservationDialogProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data } = useTables(venueId);
  const tables = data?.tables ?? [];
  // null: the server assigns the tables. An array: the host chooses them.
  const [selected, setSelected] = useState<string[] | null>(null);
  const [time, setTime] = useState(initialTime);
  // A typed time takes the calendar date it has in the night: with the day change at 05:00, 00:30 is on the next day.
  const date = slotDate ?? (time ? dateInNight(night, time, dayChangeTime) : night);
  // A table held from before the day change, or taken just after it, is in the agenda of the neighbouring night.
  const timeNight = time ? nightOfDateTime(date, time, dayChangeTime) : night;
  const intoNight = (minutesOf(time || dayChangeTime) - minutesOf(dayChangeTime) + DAY_MINUTES) % DAY_MINUTES;
  const neighbour =
    intoNight < HELD_MINUTES
      ? shiftIso(timeNight, -1)
      : intoNight > DAY_MINUTES - HELD_MINUTES
        ? shiftIso(timeNight, 1)
        : null;
  // Closed, the dialog reads nothing.
  const agenda = useAgenda(open ? venueId : null, timeNight).data;
  const beside = useAgenda(open && neighbour ? venueId : null, neighbour ?? timeNight).data;
  const [tableError, setTableError] = useState<string | null>(null);
  const canRecordDietary = useCanRecordDietary(venueId);
  const dietary = useDietaryForm();
  const resetDietary = dietary.reset;
  // From the first send, the details stay as sent: a booking saved without an answer takes its own table and moves the
  // first free time on, and changed details would book it twice.
  const [sent, setSent] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setFocus,
    formState: { errors },
  } = useForm<FormValues>({
    defaultValues: { partySize, name: "", contact: "", commentary: "" },
  });

  const watchedPartySize = Number(watch("partySize")) || 0;

  const totalSeats = useMemo(
    () =>
      tables
        .filter((t) => selected?.includes(t.id))
        .reduce((sum, t) => sum + t.seats, 0),
    [tables, selected],
  );

  // Tables held by a booked or seated reservation whose hold overlaps the chosen time, with the guest's name.
  const busy = useMemo(() => {
    const map = new Map<string, string>();
    const at = minutesOf(time);
    const around = [...(agenda?.reservations ?? []), ...(neighbour ? (beside?.reservations ?? []) : [])];
    for (const r of around) {
      if (r.status !== "booked" && r.status !== "seated") continue;
      if (Math.abs(minutesFrom(date, r.date, r.time) - at) >= HELD_MINUTES) continue;
      for (const id of r.tables ?? []) map.set(id, r.guest.name ?? "");
    }
    return map;
  }, [agenda, beside, neighbour, date, time]);

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (sent) return;
    setSelected((prev) => (prev?.some((id) => busy.has(id)) ? prev.filter((id) => !busy.has(id)) : prev));
  }, [busy, sent]);

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (open) {
      reset({ partySize, name: "", contact: "", commentary: "" });
      setSelected(null);
      setTableError(null);
      setSent(false);
      resetDietary();
    }
  }, [open, partySize, reset, resetDietary]);

  // The default can arrive late, with the grid or the day change, and must not replace a time already typed.
  const typedTime = useRef(false);
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (!open) typedTime.current = false;
    else if (!typedTime.current) setTime(initialTime);
  }, [open, initialTime]);

  function chooseMode(manual: boolean) {
    setSelected(manual ? [] : null);
    setTableError(null);
  }

  function toggleTable(id: string) {
    if (busy.has(id) && !selected?.includes(id)) return;
    setTableError(null);
    setSelected((prev) =>
      prev?.includes(id) ? prev.filter((x) => x !== id) : [...(prev ?? []), id],
    );
  }

  // Not waited for: a booking that is saved is done, however long the agenda takes to read again.
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["agenda", venueId] });
    void queryClient.invalidateQueries({ queryKey: ["availability", venueId] });
  };

  const tablesText = useTablesText(venueId);
  const placed = (saved: Reservation) => (saved.tables?.length ? tablesText(saved.tables) : t("agenda.unassigned"));
  const what = (body: CreateReservationBody, _at: Date, saved?: Reservation) =>
    [
      body.guest?.name,
      t("common.guests", { count: body.partySize }),
      t("reservation.new.description", { date: longDate(body.date), time: body.time }),
      saved ? placed(saved) : tablesText(body.tables),
    ]
      .filter(Boolean)
      .join(" · ");
  const create = useKeyedWrite<CreateReservationBody, Reservation>(open, {
    send: (body, key) => api.createReservation(venueId, body, key),
    what,
    warn: (doubt, what) =>
      t(`unsure.${doubt}`, { what, button: t("reservation.new.create"), where: t("unsure.agenda") }),
    where: () => t("unsure.agenda"),
    left: () => t("unsure.leftBooking"),
    party: ({ partySize, guest }) => ({ list: "bookings", venueId, size: partySize, name: guest?.name, contact: guest?.contact }),
    cancelled: (saved) => saved.status === "cancelled",
    refresh,
    onSaved: (saved, _body, { shown, told }) => {
      if (!told) toast.success(t("reservation.new.done"), { description: placed(saved) });
      if (shown) onOpenChange(false);
    },
    onRefused: (err) => {
      if (err instanceof ApiError && ["slot_taken", "no_suitable_table", "party_size_too_large"].includes(err.code)) {
        // With no chosen tables, the API's "those tables do not fit" has nothing to point at.
        setTableError(
          err.code === "no_suitable_table" && !selected
            ? t(hasZones(tables) ? "reservation.noTableInOneZone" : "reservation.noFreeTable")
            : errorMessage(err, t("reservation.new.failed")),
        );
        setSent(false);
        void queryClient.invalidateQueries({ queryKey: ["agenda", venueId] });
        return;
      }
      toast.error(errorMessage(err, t("reservation.new.failed")));
    },
  });

  async function onSubmit(values: FormValues) {
    const recorded = canRecordDietary ? dietary.take() : {};
    if (!recorded) return;
    if (isTooLong(values.commentary, COMMENTARY_MAX)) {
      setFocus("commentary");
      return;
    }
    if (selected?.length === 0) {
      setTableError(t("reservation.selectTable"));
      return;
    }
    if (selected && values.partySize > totalSeats) {
      setTableError(t("reservation.partyTooLarge"));
      return;
    }
    typedTime.current = true;
    setSent(true);
    await create.send({
      date,
      time,
      partySize: values.partySize,
      tables: selected ?? undefined,
      guest: {
        name: values.name || undefined,
        contact: values.contact || undefined,
      },
      commentary: values.commentary.trim() || undefined,
      // A new reservation has nothing to delete, so the form never gives `null` here.
      dietary: recorded.dietary ?? undefined,
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("reservation.new.title")}</DialogTitle>
          <DialogDescription>
            {date > night
              ? t("reservation.new.descriptionNextDay", { date: longDate(date), time, night: longDate(night) })
              : t("reservation.new.description", { date: longDate(date), time })}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <fieldset disabled={create.sending} className="min-w-0 space-y-4">
            {timeEditable && (
              <div className="space-y-2">
                <Label htmlFor="reservation-time">{t("floor.time")}</Label>
                <Input
                  id="reservation-time"
                  type="time"
                  required
                  value={time}
                  onChange={(e) => {
                    typedTime.current = true;
                    setTime(e.target.value);
                    setTableError(null);
                  }}
                />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="party-size">{t("reservation.partySize")}</Label>
              <Input
                id="party-size"
                type="number"
                min={1}
                {...register("partySize", {
                  valueAsNumber: true,
                  required: t("reservation.partySizeRequired"),
                  min: { value: 1, message: t("reservation.atLeastOne") },
                  onChange: () => setTableError(null),
                })}
              />
              {errors.partySize && (
                <p className="text-sm text-destructive">{errors.partySize.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label id="new-reservation-tables-label">{t("reservation.tables")}</Label>
              {tables.length > 0 && (
                <div
                  role="radiogroup"
                  aria-labelledby="new-reservation-tables-label"
                  aria-describedby={tableError ? "new-reservation-tables-error" : undefined}
                  className="flex flex-wrap gap-x-5"
                >
                  {[false, true].map((manual) => (
                    <label key={String(manual)} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9 coarse:min-h-11">
                      <input
                        type="radio"
                        name="new-reservation-table-mode"
                        className="size-4 accent-primary"
                        checked={manual === (selected !== null)}
                        onChange={() => chooseMode(manual)}
                      />
                      {t(manual ? "reservation.tablesChoose" : "reservation.tablesAuto")}
                    </label>
                  ))}
                </div>
              )}
              {tables.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("reservation.noTables")}
                </p>
              ) : selected && (
                <div
                  role="group"
                  aria-labelledby="new-reservation-tables-label"
                  aria-invalid={tableError ? true : undefined}
                  aria-describedby={tableError ? "new-reservation-tables-error" : undefined}
                  className="flex flex-wrap gap-2"
                >
                  {tables.map((tbl) => {
                    const isBusy = busy.has(tbl.id);
                    const isChosen = selected.includes(tbl.id);
                    const why = [t("reservation.tableBusy"), busy.get(tbl.id)].filter(Boolean).join(" · ");
                    return (
                      <Button
                        key={tbl.id}
                        type="button"
                        variant={isChosen ? "default" : "outline"}
                        size="sm"
                        aria-pressed={isChosen}
                        aria-disabled={(isBusy && !isChosen) || undefined}
                        aria-describedby={isBusy ? `new-reservation-busy-${tbl.id}` : undefined}
                        className={cn(
                          isBusy && "h-auto sm:h-auto coarse:h-auto flex-col gap-0 py-1",
                          isBusy && !isChosen && "cursor-not-allowed border-dashed bg-muted text-muted-foreground",
                        )}
                        onClick={() => toggleTable(tbl.id)}
                      >
                        {tbl.name} · {tbl.seats}
                        {isBusy && (
                          <span id={`new-reservation-busy-${tbl.id}`} className="text-xs font-normal">
                            {why}
                          </span>
                        )}
                      </Button>
                    );
                  })}
                </div>
              )}
              {tableError && (
                <p id="new-reservation-tables-error" role="alert" className="text-sm text-destructive">
                  {tableError}
                </p>
              )}
              {selected && (
                <p
                  className={
                    watchedPartySize > totalSeats && selected.length > 0
                      ? "text-sm text-destructive"
                      : "text-sm text-muted-foreground"
                  }
                >
                  {t("reservation.selected", {
                    seats: t("common.seats", { count: totalSeats }),
                    guests: t("common.guests", { count: watchedPartySize }),
                  })}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="guest-name">{t("reservation.guestName")}</Label>
                <Input id="guest-name" placeholder={t("reservation.guestNamePlaceholder")} {...register("name")} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="guest-contact">{t("reservation.contact")}</Label>
                <Input
                  id="guest-contact"
                  placeholder={t("reservation.contact.placeholder")}
                  {...register("contact")}
                />
              </div>
            </div>

            {canRecordDietary && <DietaryFields form={dietary} />}

            <div className="space-y-2">
              <Label htmlFor="reservation-commentary">{t("reservation.note")}</Label>
              <LimitedTextarea
                id="reservation-commentary"
                text={watch("commentary")}
                limit={COMMENTARY_MAX}
                hint={t(canRecordDietary ? "reservation.noteHintDietary" : "reservation.noteHint", { max: COMMENTARY_MAX })}
                placeholder={t("reservation.notePlaceholder")}
                {...register("commentary")}
              />
            </div>

            {onRetryDayChange && <DayChangeUnknown onRetry={onRetryDayChange} />}
          </fieldset>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={create.sending || onRetryDayChange !== undefined}>
              {create.sending ? t("reservation.new.creating") : t("reservation.new.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
