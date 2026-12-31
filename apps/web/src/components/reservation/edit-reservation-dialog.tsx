import { errorMessage, isApiError, isRefusal, isUnknownOutcome } from "@/lib/error-message";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { statusLabel } from "@/components/agenda/status-badge";
import { guestsText } from "@/components/floor/guests-text";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LoadError } from "@/components/load-error";
import { CONSENT_OPTIONS, ConsentSelect } from "@/components/reservation/consent-select";
import { isTooLong, LimitedTextarea } from "@/components/limited-textarea";
import { DietaryFields, useDietaryForm } from "@/components/dietary/dietary-fields";
import { DietarySummary } from "@/components/dietary/dietary-summary";
import { ConflictNotice, StoredNow } from "@/components/reservation/conflict-notice";
import { useCanRecordDietary } from "@/hooks/use-can-record-dietary";
import type { FreshRead } from "@/hooks/use-dietary-shortcut";
import { position } from "@/hooks/use-keyed-write";
import { useReadFirst, useWholePresses } from "@/hooks/use-read-first";
import { canEditDetails, type Conflict, mayBeAnotherGuest, type Reopened, useReservationConflict } from "@/hooks/use-reservation-conflict";
import { useT } from "@/i18n";
import { api, COMMENTARY_MAX, type Consent, type Reservation } from "@/lib/api";
import { dietaryChange, draftFrom, isEmptyDietary } from "@/lib/dietary";
import { refreshBookings, rememberReservation } from "@/lib/reservation-cache";

interface EditValues {
  name: string;
  contact: string;
  consent: Consent;
  rating: string;
  commentary: string;
}

const NO_RATING = "none";
/** The longest contact the engine takes. */
const CONTACT_MAX = 254;

function toValues(reservation: Reservation | null): EditValues {
  return {
    name: reservation?.guest.name ?? "",
    contact: reservation?.guest.contact ?? "",
    consent: reservation?.guest.consent ?? "unknown",
    rating: reservation?.rating ? String(reservation.rating) : NO_RATING,
    commentary: reservation?.commentary ?? "",
  };
}

/**
 * Tab while the fields are off. Radix sends it from the last button to the first field, and does not see that a
 * `<fieldset disabled>` turned that one off, so it would stay on the last button.
 */
function tabAmongButtons(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab") return;
  event.preventDefault();
  // Radix would go on from the button that this one moves to.
  event.stopPropagation();
  const live = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
  const at = live.findIndex((button) => button === document.activeElement);
  live.at(event.shiftKey ? Math.max(at, 0) - 1 : (at + 1) % live.length)?.focus();
}

/** The fields have just come on. The focus goes to the first, unless the person has taken it from the dialog. */
function focusFirstField(fields: HTMLFieldSetElement | null) {
  if (fields?.closest("[role=dialog]") !== document.activeElement) return;
  // Without moving the window, which the person may have scrolled: a tap on its way would land on something else.
  fields?.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
}

/** Why the fields have gone off. It takes the focus that they lose, and the one that waited for them to come on. */
function focusReason(reason: HTMLParagraphElement | null) {
  const active = document.activeElement;
  if (!reason || !active) return;
  const lost = active === document.body || active.matches("[role=dialog]") || active.closest("fieldset");
  if (lost) reason.focus();
}

export function EditReservationDialog({
  venueId,
  reservation,
  fresh,
  onOpenChange,
  startOnDietary,
  onSaved,
  onCloseAutoFocus,
}: {
  venueId: string;
  reservation: Reservation | null;
  /** For a dialog that opens before its booking is read. Until it is, `reservation` is the copy the screen had. */
  fresh?: FreshRead;
  onOpenChange: (open: boolean) => void;
  /** Opens with the allergy and diet fields out and focused. */
  startOnDietary?: boolean;
  onSaved?: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const {
    handleSubmit,
    reset,
    control,
    register,
    watch,
    setFocus,
    getValues,
    setValue,
  } = useForm<EditValues>({ defaultValues: toValues(reservation) });

  // One key for each write, kept until it is known to be saved: the same details after a lost answer repeat it. Several,
  // because the dialog can be on another booking while one is on its way. `doubted`: the message of its booking, `of`,
  // is about it, among others. Only its own answer settles it, and never a read of the booking.
  const writes = useRef(new Map<string, { key: string; lost: boolean; of: string; doubted: boolean }>());
  const canRecordDietary = useCanRecordDietary(venueId);
  const dietary = useDietaryForm();
  const resetDietary = dietary.reset;
  const reading = fresh?.state === "reading";
  const failed = fresh?.state === "failed";
  const { opened: openedAs, base, conflict, saving, startSave, reread, outdated, clear, gone } = useReservationConflict(
    venueId,
    reservation,
    { on: !reading && !failed, onClosed, onReopened },
  );
  // What was said when the booking was opened again. It is said once more if that happens twice before a save.
  const told = useRef<Reopened | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const off = saving || reading;
  const closed = base !== null && !canEditDetails(base.status);
  const presses = useWholePresses(off || closed, readAgain);
  // The second tap of a double tap on the button that opened this lands on it, or outside it. So does the one on the button
  // that closed the question over it.
  const { question, answers, tooSoon, again } = useReadFirst();

  const stored = toValues(base);
  const opened = toValues(openedAs);
  const reasonId = useId();
  const missing = failed && isApiError(fresh.error, "reservation_not_found");
  let notice = "";
  if (missing) notice = errorMessage(fresh.error, t("floor.card.loadFailed"));
  else if (closed && !conflict && !reading && !failed) notice = t("reservation.edit.closed", { status: statusLabel(base.status) });
  // The question about deleting, asked `of` the booking as it was then. Read with anything else, there is nothing left to
  // confirm and it is `over`, but it stays until the person closes it: gone by itself it would look answered, and leave
  // fields that have just come on under the finger. The engine takes no other change to a closed booking that keeps its
  // allergies, so a no-show was undone, also if it is closed again by the time it is read. Closed, it fades as it was.
  const [asked, setAsked] = useState<{ of: Reservation; open: boolean; over: boolean } | null>(null);
  if (asked?.open && !asked.over && asked.of !== base) {
    // Deleted by somebody else with the booking still closed: it goes, and the fields under it are off.
    const deleted = !base || (closed && !base.dietary);
    setAsked({ ...asked, open: !deleted, over: !deleted });
  }
  const asking = asked !== null && asked.open && !asked.over && canRecordDietary;
  const stopAsking = () => {
    again();
    setAsked((now) => now && { ...now, open: false });
  };
  // A field is marked when what is stored is no longer what the dialog opened with, and saving would replace it.
  const nameTaken = stored.name !== opened.name && watch("name").trim() !== stored.name.trim();
  const contactTaken = stored.contact !== opened.contact && watch("contact").trim() !== stored.contact.trim();
  const consentTaken = stored.consent !== opened.consent && watch("consent") !== stored.consent;
  const ratingTaken = stored.rating !== opened.rating && watch("rating") !== stored.rating;
  const noteTaken =
    stored.commentary.trim() !== opened.commentary.trim() && watch("commentary").trim() !== stored.commentary.trim();
  const dietaryTaken =
    dietaryChange(draftFrom(openedAs?.dietary), base?.dietary).kind !== "unchanged" &&
    dietaryChange(dietary.draft, base?.dietary).kind !== "unchanged";

  /** Focuses why nothing was saved, for a screen reader to read it. Off it first: it may have the focus already. */
  function readAgain() {
    const why = dialog.current?.querySelector<HTMLElement>("[role=alert][tabindex]") ?? dialog.current;
    why?.blur();
    why?.focus();
  }

  /** Fields nobody touched take what is stored now, and the others keep what was typed. */
  function rebase(from: Reservation, to: Reservation) {
    const before = toValues(from);
    const after = toValues(to);
    const typed = getValues();
    if (typed.name.trim() === before.name.trim()) setValue("name", after.name);
    if (typed.contact.trim() === before.contact.trim()) setValue("contact", after.contact);
    if (typed.consent === before.consent) setValue("consent", after.consent);
    if (typed.rating === before.rating) setValue("rating", after.rating);
    if (typed.commentary.trim() === before.commentary.trim()) setValue("commentary", after.commentary);
    dietary.rebase(to.dietary);
  }

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useLayoutEffect(() => {
    if (openedAs === reservation) told.current = null;
    reset(toValues(openedAs));
    resetDietary(openedAs?.dietary);
  }, [openedAs, reset, resetDietary]);

  /** Whether the details in the form are not the ones of `now`. Allergies and diets apart. */
  function detailsDiffer(now: EditValues) {
    const typed = getValues();
    return (
      typed.name.trim() !== now.name.trim() ||
      typed.contact.trim() !== now.contact.trim() ||
      typed.consent !== now.consent ||
      typed.rating !== now.rating ||
      typed.commentary.trim() !== now.commentary.trim()
    );
  }

  /** What was entered was taken out of the form, when the booking was opened again before, and has not been saved since. */
  const takenOut = () => ["dietaryGone", "keptDietaryGone", "otherGuestEntered"].includes(told.current ?? "");

  /** Somebody else has closed the booking, or changed it since. What was entered stays in sight, and is not saved. */
  function onClosed(from: Reservation, to: Reservation, said: Conflict | null): Conflict | null {
    rebase(from, to);
    if (!canEditDetails(from.status)) return said;
    const unsaved =
      detailsDiffer(toValues(to)) ||
      takenOut() ||
      (dietaryChange(dietary.draft, from.dietary).kind !== "unchanged" &&
        dietaryChange(dietary.draft, to.dietary).kind !== "unchanged");
    return unsaved ? { kind: "changed", withdrawn: false } : null;
  }

  /**
   * The booking can be edited again. The details that were entered stay for the person to check. A change to the
   * allergies and diets does not, nor does anything if the guest may be another.
   */
  function onReopened(from: Reservation, to: Reservation, said: Conflict | null) {
    const before = told.current;
    const dietaryGone =
      before === "dietaryGone" ||
      before === "keptDietaryGone" ||
      (dietaryChange(dietary.draft, from.dietary).kind !== "unchanged" &&
        dietaryChange(dietary.draft, to.dietary).kind !== "unchanged");
    if (openedAs && mayBeAnotherGuest(openedAs, to)) {
      const entered = detailsDiffer(toValues(from)) || dietaryGone || before === "otherGuestEntered" || said?.kind === "changed";
      return tell(entered ? "otherGuestEntered" : "otherGuest", true);
    }
    rebase(from, to);
    resetDietary(to.dietary);
    const kept = detailsDiffer(toValues(to));
    if (kept) return tell(dietaryGone ? "keptDietaryGone" : "kept", false);
    if (dietaryGone) return tell("dietaryGone", true);
    if (before === "otherGuest" || before === "otherGuestEntered") return tell(before, true);
    return { startOver: true, conflict: null };
  }

  function tell(says: Reopened, startOver: boolean) {
    told.current = says;
    return { startOver, conflict: { kind: "reopened", says } as const };
  }

  async function onSubmit(values: EditValues) {
    if (!reservation || !base || off || failed || closed) return;
    const recorded = canRecordDietary ? dietary.take() : {};
    if (!recorded) return;
    if (isTooLong(values.commentary, COMMENTARY_MAX)) {
      setFocus("commentary");
      return;
    }
    // Only what differs from what is stored, as the dialog last read it: a field sent as it was would undo another
    // person's save.
    const commentary = values.commentary.trim();
    const [name, contact] = [values.name.trim(), values.contact.trim()];
    const guest = {
      ...(name !== stored.name.trim() && { name }),
      ...(contact !== stored.contact.trim() && { contact }),
      ...(values.consent !== stored.consent && { consent: values.consent }),
    };
    const changes = {
      ...(Object.keys(guest).length > 0 && { guest }),
      ...(values.rating !== stored.rating && { rating: values.rating === NO_RATING ? null : Number(values.rating) }),
      ...(commentary !== stored.commentary.trim() && { commentary }),
      ...recorded,
    };
    // The API refuses an empty body. Nothing is written, so close without saying anything was saved.
    if (Object.keys(changes).length === 0) {
      onOpenChange(false);
      return;
    }
    clear();
    told.current = null;
    await send(reservation, base, changes);
  }

  /** Sends `changes` to the booking, which was last read as `base`. */
  async function send(reservation: Reservation, base: Reservation, changes: Parameters<typeof api.modifyReservation>[2]) {
    // A deletion of health data carries no version: it must not be refused because the booking changed.
    const withdrawal = changes.dietary === null && Object.keys(changes).length === 1;
    // In a closed booking, whatever else was entered stays unsaved.
    const others =
      closed &&
      (detailsDiffer(stored) ||
        takenOut() ||
        (!isEmptyDietary(dietary.draft) && dietaryChange(dietary.draft, base.dietary).kind !== "unchanged"));
    const body = withdrawal ? changes : { ...changes, version: base.version };
    const sent = JSON.stringify([reservation.id, base.version, body]);
    const write = writes.current.get(sent) ?? { key: crypto.randomUUID(), lost: false, of: reservation.id, doubted: false };
    writes.current.set(sent, write);
    // Not dismissed before sending: a message with the same id, raised while this one leaves, would leave with it.
    const unsureId = `edit:${reservation.id}`;
    const what = [base.guest.name, base.time].filter(Boolean).join(" · ");
    // The dialog can be opened again and send the same write while the first send is on its way: one saved, both are.
    const known = () => writes.current.get(sent) !== write;
    const unsure = () => {
      if (known()) return;
      write.doubted = true;
      toast.error(t("unsure.edit", { what, where: t("unsure.agenda") }), {
        id: unsureId,
        position: position(),
        // The person has looked into them.
        onDismiss: () => ofBooking().forEach((one) => (one.doubted = false)),
      });
    };
    const ofBooking = () => [...writes.current.values()].filter((one) => one.of === reservation.id);
    /** This write is no longer in doubt. The message goes, unless another one of the booking still is. */
    const settle = () => {
      write.doubted = false;
      if (!ofBooking().some((one) => one.doubted)) toast.dismiss(unsureId);
    };
    // The fields go off while it saves, and would drop the focus.
    saveButton.current?.focus();
    const { still, answered, done } = startSave(unsure);
    try {
      const saved = await api.modifyReservation(venueId, reservation.id, body, write.key).finally(answered);
      writes.current.delete(sent);
      rememberReservation(queryClient, venueId, saved);
      // The guest record follows a corrected name or contact.
      void queryClient.invalidateQueries({ queryKey: ["guests", venueId] });
      void queryClient.invalidateQueries({ queryKey: ["guest", venueId] });
      void queryClient.invalidateQueries({ queryKey: ["floor", venueId] });
      // The floor card keeps what it read for a while, and must not show the old allergies.
      void queryClient.invalidateQueries({ queryKey: ["reservation", venueId] });
      await queryClient.invalidateQueries({ queryKey: ["agenda", venueId] });
      settle();
      // Named: by now the dialog can be of another booking, and this one must not read as saved.
      const description = [saved.guest.name, saved.time].filter(Boolean).join(" · ");
      if (others) {
        // With an id of its own: the same words about another booking must not take its place.
        toast.error(t("reservation.conflict.withdrawnClosed", { status: statusLabel(saved.status) }), { id: `others:${saved.id}`, description });
      } else toast.success(t(closed && !saved.dietary ? "dietary.deleted" : "reservation.edit.done"), { description });
      if (!still()) return;
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      // Off Save before it works again, for the person to read what happened first.
      if (still()) dialog.current?.focus();
      if (known()) return;
      const notFound = isApiError(err, "reservation_not_found");
      if (isUnknownOutcome(err)) {
        write.lost = true;
        refreshBookings(queryClient, venueId);
        return unsure();
      }
      // A rate limit, an ended session or a busy venue says nothing of an earlier send of the same write.
      if (write.lost && !isRefusal(err) && !notFound) {
        unsure();
        if (!isApiError(err, "venue_busy")) toast.error(errorMessage(err, t("errors.api.unknown_outcome")));
        return;
      }
      settle();
      if (isApiError(err, "reservation_changed")) await onChanged(base, changes.dietary === null, what);
      else if (notFound && still()) gone();
      // With the dialog on something else, a message that names the booking is all there is.
      else {
        const text = notFound ? t("reservation.conflict.gone") : errorMessage(err, t("reservation.edit.failed"));
        toast.error(text, still() ? undefined : { description: what });
      }
    } finally {
      done();
    }
  }

  async function onChanged(from: Reservation, deletesDietary: boolean, what: string) {
    let withdrawn = false;
    // The refused body held the deletion along with other changes. The deletion goes again, alone and unversioned.
    if (deletesDietary) {
      try {
        rememberReservation(queryClient, venueId, await api.modifyReservation(venueId, from.id, { dietary: null }));
        withdrawn = true;
      } catch (err) {
        toast.error(errorMessage(err, t("dietary.deleteFailed")));
      }
    }
    const { fresh, stillShown } = await reread({ withdrawn });
    if (!stillShown) {
      if (withdrawn) toast.success(t("dietary.deleted"), { description: what });
      toast.error(t("reservation.conflict.unsaved"), { description: what });
    } else if (typeof fresh !== "string") {
      rebase(from, fresh);
    }
  }

  // Next to the reason why it is all that is left.
  const deletion = closed && canRecordDietary && dietary.stored && (
    <Button
      ref={deleteButton}
      type="button"
      variant="outline"
      aria-describedby={reasonId}
      className="w-full aria-disabled:opacity-50"
      // Not `disabled`, which would drop the focus that comes back from the question.
      aria-disabled={saving || undefined}
      onClick={saving || !base ? undefined : () => setAsked({ of: base, open: true, over: false })}
    >
      {t("dietary.delete")}
    </Button>
  );

  return (
    <Dialog open={reservation !== null} onOpenChange={onOpenChange}>
      <DialogContent
        ref={dialog}
        {...answers}
        {...(fresh && {
          // A mouse too: its second click must not close what the first one opened.
          onPointerDownOutside: (event) => {
            if (tooSoon(event.detail.originalEvent.timeStamp)) event.preventDefault();
          },
          // The first control that is on is Cancel, and nobody has chosen it.
          onOpenAutoFocus: (event) => {
            event.preventDefault();
            dialog.current?.focus();
          },
        })}
        {...presses.keys}
        onInteractOutside={(event) => {
          // The second tap on "Keep" or the cross of the question, which is still fading over this.
          if (event.target instanceof Element && event.target.closest("[data-slot^=dialog-][data-state=closed]")) event.preventDefault();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onKeyDownCapture={(event) => {
          presses.keys.onKeyDownCapture(event);
          if (off || closed) tabAmongButtons(event);
        }}
      >
        <DialogHeader>
          {/* Not the lines under it, which can change as the booking is read: a tap counts by then. */}
          <DialogTitle ref={fresh ? question : undefined}>{t(canRecordDietary ? "reservation.edit.titleDietary" : "reservation.edit.title")}</DialogTitle>
          <DialogDescription>
            {openedAs?.guest.name
              ? t("reservation.edit.description", { name: openedAs.guest.name })
              : t("reservation.edit.descriptionUnnamed")}
            {openedAs && fresh && (
              <>
                {" "}
                <span className="mt-1 block font-medium text-foreground">
                  {t("reservation.edit.summary", {
                    guests: guestsText(openedAs.partySize),
                    table: (openedAs.tables ?? []).map((id) => fresh.tableNames[id] ?? t("floor.card.table")).join(", ") || "—",
                    time: openedAs.time,
                  })}
                </span>
              </>
            )}
          </DialogDescription>
          {/* It keeps its line: the fields must not move under a finger as they come on. */}
          {fresh && (
            <p role="status" className="min-h-5 text-sm text-muted-foreground">
              {reading && t("floor.card.loading")}
            </p>
          )}
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} onPointerDownCapture={presses.onPointerDownCapture} className="space-y-4">
          {notice && (
            <p
              ref={focusReason}
              id={reasonId}
              role="alert"
              tabIndex={-1}
              className="rounded-lg border-2 border-destructive bg-danger-soft px-3 py-2 text-sm"
            >
              {notice}
            </p>
          )}
          {notice && deletion}
          {failed && !missing && <LoadError title={t("floor.card.loadFailed")} error={fresh.error} onRetry={fresh.retry} />}
          {!failed && (
            <fieldset
              ref={fresh?.state === "read" ? focusFirstField : undefined}
              disabled={off || closed}
              aria-describedby={closed ? reasonId : undefined}
              onClickCapture={presses.onFieldCapture}
              className="min-w-0 space-y-4"
            >
              {canRecordDietary && <DietaryFields form={dietary} startOpen={startOnDietary} closed={closed} />}
              <div className="space-y-2">
                <Label htmlFor="edit-name">{t("reservation.guestName")}</Label>
                <Input
                  id="edit-name"
                  autoComplete="off"
                  aria-describedby={nameTaken ? "edit-name-stored" : undefined}
                  {...register("name")}
                />
                {nameTaken && <StoredNow id="edit-name-stored" value={stored.name || "—"} />}
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-contact">{t("reservation.contact")}</Label>
                <Input
                  id="edit-contact"
                  autoComplete="off"
                  maxLength={CONTACT_MAX}
                  aria-describedby={contactTaken ? "edit-contact-stored" : undefined}
                  {...register("contact")}
                />
                {contactTaken && <StoredNow id="edit-contact-stored" value={stored.contact || "—"} />}
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-consent">{t("reservation.contactConsent")}</Label>
                <Controller
                  name="consent"
                  control={control}
                  render={({ field }) => (
                    <ConsentSelect
                      id="edit-consent"
                      value={field.value}
                      onChange={field.onChange}
                      describedBy={consentTaken ? "edit-consent-stored" : undefined}
                    />
                  )}
                />
                {consentTaken && (
                  <StoredNow
                    id="edit-consent-stored"
                    value={CONSENT_OPTIONS.find((o) => o.value === stored.consent)?.label ?? ""}
                  />
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-rating">{t("reservation.edit.rating")}</Label>
                <Controller
                  name="rating"
                  control={control}
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger
                        id="edit-rating"
                        className="w-full"
                        aria-describedby={ratingTaken ? "edit-rating-stored" : undefined}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_RATING}>{t("reservation.edit.noRating")}</SelectItem>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <SelectItem key={n} value={String(n)}>
                            {n}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                {ratingTaken && (
                  <StoredNow
                    id="edit-rating-stored"
                    value={stored.rating === NO_RATING ? t("reservation.edit.noRating") : stored.rating}
                  />
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="edit-commentary">{t("reservation.note")}</Label>
                <LimitedTextarea
                  id="edit-commentary"
                  text={watch("commentary")}
                  limit={COMMENTARY_MAX}
                  hint={t(canRecordDietary ? "reservation.noteHintDietary" : "reservation.noteHint", { max: COMMENTARY_MAX })}
                  placeholder={t("reservation.notePlaceholder")}
                  aria-describedby={noteTaken ? "edit-commentary-stored" : undefined}
                  {...register("commentary")}
                />
                {noteTaken && (
                  <StoredNow id="edit-commentary-stored" value={stored.commentary || t("reservation.conflict.noNote")} />
                )}
              </div>
            </fieldset>
          )}

          <ConflictNotice
            conflict={conflict}
            status={base?.status}
            openedStatus={openedAs?.status}
            closed={closed}
            id={reasonId}
            takesFocus
          />
          {!notice && deletion}

          {/* Under the message, not by the fields: on a phone, Save must not be reached without passing it. */}
          {canRecordDietary &&
            dietaryTaken &&
            (base?.dietary ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">{t("reservation.conflict.dietaryStored")}</p>
                <DietarySummary dietary={base.dietary} />
              </div>
            ) : (
              <p className="text-sm font-medium">{t("reservation.conflict.dietaryDeleted")}</p>
            ))}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            {/* `aria-disabled` while it saves and not `disabled`, which would drop the focus. */}
            <Button
              ref={saveButton}
              type="submit"
              className="aria-disabled:opacity-50"
              aria-disabled={saving || undefined}
              disabled={reading || failed || closed || conflict?.kind === "gone"}
              onClickCapture={presses.onSaveCapture}
            >
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {/* The question of the menu of the agenda. */}
      <ConfirmDialog
        open={asked !== null && asked.open && canRecordDietary}
        over={asked?.over}
        steady
        title={asked?.over ? t("reservation.conflict.undone", { status: statusLabel(asked.of.status) }) : t("dietary.deleteTitle")}
        description={
          asked?.over
            ? t(base?.dietary ? "reservation.conflict.nothingDeleted" : "reservation.conflict.dietaryDeleted")
            : t("dietary.deleteDescription", {
                time: asked?.of.time ?? "",
                name: asked?.of.guest.name || t("agenda.rowGuestless"),
              })
        }
        confirmLabel={t("dietary.delete")}
        onConfirm={() => {
          // Its button is still there while the question fades, and until the screen is drawn with what was read.
          if (!asking || outdated()) return;
          stopAsking();
          if (reservation && base) void send(reservation, base, { dietary: null });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Gone if the booking was opened again.
          if (deleteButton.current) deleteButton.current.focus();
          else readAgain();
        }}
        onClose={stopAsking}
      />
    </Dialog>
  );
}
