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
import { DeletionQuestion } from "@/components/dietary/deletion-question";
import { DietaryFields, useDietaryForm } from "@/components/dietary/dietary-fields";
import { DietarySummary } from "@/components/dietary/dietary-summary";
import { conflictText, ConflictNotice, StoredNow } from "@/components/reservation/conflict-notice";
import { useCanRecordDietary } from "@/hooks/use-can-record-dietary";
import type { FreshRead } from "@/hooks/use-dietary-shortcut";
import { position } from "@/hooks/use-keyed-write";
import { useReadFirst, useWholePresses } from "@/hooks/use-read-first";
import {
  canEditDetails,
  type Conflict,
  type DietaryRefusal,
  mayBeAnotherGuest,
  type Reopened,
  useReservationConflict,
} from "@/hooks/use-reservation-conflict";
import { useT } from "@/i18n";
import { api, COMMENTARY_MAX, type Consent, type Reservation } from "@/lib/api";
import { dietaryChange, type DietaryInput, draftFrom, isEmptyDietary, isRecorded } from "@/lib/dietary";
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
  const canRecordDietary = useCanRecordDietary(venueId, reservation?.dietary);
  const dietary = useDietaryForm();
  const resetDietary = dietary.reset;
  const reading = fresh?.state === "reading";
  const failed = fresh?.state === "failed";
  const { opened: openedAs, base, conflict, refused, dietaryOff, dietaryVersion, saving, startSave, reread, stay, outdated, clear, gone } = useReservationConflict(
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
  /** Whether what was entered of allergies and diets is not what `now` has. */
  const dietaryDiffers = (now?: Reservation | null) => dietaryChange(dietary.draft, now?.dietary).kind !== "unchanged";
  const dietaryUnsaved = dietaryOff && dietaryDiffers(base);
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
  // Always with a closed booking: what can be deleted there is in sight, also once its deletion is chosen.
  const dietaryTaken =
    dietaryDiffers(base) && (closed || dietaryChange(draftFrom(openedAs?.dietary), base?.dietary).kind !== "unchanged");

  /** How a refused change of allergies and diets stands with what is stored now: what was `sent`, or what is still entered. */
  const refusal = (sent: DietaryInput | null | undefined, alone: boolean) => (now?: Reservation): DietaryRefusal => {
    const asked = sent === null || (sent === undefined && isEmptyDietary(dietary.draft)) ? "deletion" : "change";
    return { asked, alone, met: now !== undefined && (sent === null ? !now.dietary : !dietaryDiffers(now)) };
  };

  /** Focuses why nothing was saved, for a screen reader to read it. Off it first: it may have the focus already. */
  function readAgain() {
    const why = dialog.current?.querySelector<HTMLElement>("[role=alert][tabindex]") ?? dialog.current;
    why?.blur();
    why?.focus();
  }

  /**
   * Fields that are as in `before` take what is stored now, and the others keep what was typed. After a save, `before`
   * is what was sent.
   */
  function rebase(from: Reservation, to: Reservation, before = toValues(from)) {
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
    const others = detailsDiffer(toValues(to)) || takenOut();
    if (dietaryOff && dietaryDiffers(to)) return { kind: "changed", dietary: refusal(undefined, !others)(to) };
    const entered = dietaryChange(dietary.draft, from.dietary).kind !== "unchanged" && dietaryDiffers(to);
    return others || entered ? { kind: "changed" } : null;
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
    // It was refused in this window, which cannot take it again: it stays in sight, with the reason.
    if (dietaryOff && dietaryDiffers(to)) {
      return { startOver: false, conflict: { kind: "changed", dietary: refusal(undefined, !detailsDiffer(toValues(to)))(to) } as const };
    }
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
    const recorded = canRecordDietary && !dietaryOff ? dietary.take() : {};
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
    // The API refuses an empty body. Nothing is written, so close without saying anything was saved, unless allergies
    // and diets are still unsaved.
    if (Object.keys(changes).length === 0) {
      if (dietaryUnsaved) readAgain();
      else onOpenChange(false);
      return;
    }
    clear();
    told.current = null;
    await send(reservation, base, changes);
  }

  /** Sends `changes` to the booking, which was last read as `base`. */
  async function send(reservation: Reservation, base: Reservation, changes: Parameters<typeof api.modifyReservation>[2]) {
    // In a closed booking, whatever else was entered stays unsaved.
    const others =
      closed && (detailsDiffer(stored) || takenOut() || (!isEmptyDietary(dietary.draft) && dietaryDiffers(base)));
    const alone = changes.dietary !== undefined && Object.keys(changes).length === 1 && !others;
    // Allergies and diets go on the version that the person saw, whatever has been read since: the engine refuses them if
    // the booking has changed in anything (ADR-0027). Of a closed booking, that is the one the question names.
    const version = changes.dietary === undefined || closed ? base.version : dietaryVersion;
    const body = { ...changes, version };
    const sent = JSON.stringify([reservation.id, base.version, body]);
    const before = writes.current.get(sent);
    const write = before ?? { key: crypto.randomUUID(), lost: false, of: reservation.id, doubted: false };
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
      // A write that had been saved is not applied again: its answer is the booking as it is now.
      const changedSince = before !== undefined && changes.dietary !== undefined && !isRecorded(changes.dietary, saved.dietary);
      const without = dietaryOff && dietaryDiffers(saved);
      // What was not saved is said in its window, or in a message if that is gone.
      const unsaved = !changedSince && still() && (without || (closed && others && !canEditDetails(saved.status)));
      if (closed && !changedSince) {
        if (!unsaved) sayDeleted(saved, others);
      } else {
        // Named: by now the dialog can be of another booking, and this one must not read as saved.
        const description = [saved.guest.name, saved.time].filter(Boolean).join(" · ");
        if (changedSince || (without && !unsaved)) {
          toast.warning(t(changedSince ? "dietary.changedSince" : "dietary.savedWithout"), { description, duration: Infinity });
        } else toast.success(t("reservation.edit.done"), { description });
      }
      if (!still()) return;
      if (unsaved) {
        // The fields are off while it saves, so what they have now was sent, except in a closed booking. It is no longer
        // pending: the answer to a repeated save can have what somebody else wrote after it.
        rebase(base, saved, closed ? undefined : getValues());
        return stay(saved, closed ? { kind: "withdrawnClosed" } : { kind: "changed", dietary: refusal(undefined, true)(saved) });
      }
      if (!changedSince) onSaved?.();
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
      if (isApiError(err, "reservation_changed")) await onChanged(base, changes, alone, what);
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

  /** The allergies and diets of a closed booking are deleted. `others`: something else was entered, and stays unsaved. */
  function sayDeleted(now: Reservation, others: boolean) {
    const description = [now.guest.name, now.time].filter(Boolean).join(" · ");
    // With an id of its own: the same words about another booking must not take its place.
    if (others) toast.error(t("reservation.conflict.withdrawnClosed", { status: statusLabel(now.status) }), { id: `others:${now.id}`, description });
    else toast.success(t("dietary.deleted"), { description });
  }

  async function onChanged(from: Reservation, sent: { dietary?: DietaryInput | null }, alone: boolean, what: string) {
    const { fresh, conflict, stillShown } = await reread(dietaryOff || sent.dietary !== undefined ? refusal(sent.dietary, alone) : undefined);
    // The message comes with Save on again, over what was just read: the second tap of a double one has not seen either.
    if (stillShown) again();
    if (closed && typeof fresh !== "string" && !fresh.dietary) {
      // Somebody else had deleted them already. Opened again, it may be of another guest: what was typed goes.
      if (!alone && stillShown && !canEditDetails(fresh.status)) {
        rebase(from, fresh);
        return stay(fresh, { kind: "withdrawnClosed" });
      }
      sayDeleted(fresh, !alone);
      if (!stillShown) return;
      onSaved?.();
      onOpenChange(false);
    } else if (!stillShown) {
      const said = { id: `refused:${from.id}`, description: what };
      if (!alone || conflict.kind === "gone") toast.error(t("reservation.conflict.unsaved"), said);
      else if (sent.dietary === null && conflict.kind === "changed" && conflict.dietary?.met) toast.success(t("dietary.deleted"), said);
      else {
        const now = typeof fresh === "string" ? from : fresh;
        toast.error(conflictText(t, conflict, { status: now.status, openedStatus: from.status, closed: !canEditDetails(now.status) }), said);
      }
    } else if (typeof fresh !== "string") {
      // Opened again just then, and maybe of another guest: what was entered goes, as in `onReopened`.
      if (closed && !alone && openedAs && canEditDetails(fresh.status) && mayBeAnotherGuest(openedAs, fresh)) {
        return stay(fresh, tell("otherGuestEntered", true).conflict, true);
      }
      rebase(from, fresh);
    }
  }

  // Next to the reason why it is all that is left.
  const deletion = closed && canRecordDietary && !dietaryOff && dietary.stored && (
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
          // What was refused has to be read, and a second tap on Save can land beside the window. What was entered and is
          // not saved is only thrown away with Cancel.
          if (refused || conflict || detailsDiffer(stored) || dietaryDiffers(base)) event.preventDefault();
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
              {canRecordDietary && <DietaryFields form={dietary} startOpen={startOnDietary} closed={closed} off={dietaryOff} />}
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
          {dietaryUnsaved && !isEmptyDietary(dietary.draft) && (
            <div className="space-y-1">
              <p className="text-sm font-medium">{t("dietary.conflict.unsaved")}</p>
              <DietarySummary dietary={dietary.draft} />
            </div>
          )}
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
        title={asked?.over ? t("dietary.deleteUndone") : t("dietary.deleteTitle")}
        description={
          asked?.over
            ? t(base?.dietary ? "dietary.deleteNothing" : "reservation.conflict.dietaryDeleted")
            : <DeletionQuestion venueId={venueId} booking={asked?.of ?? null} />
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
