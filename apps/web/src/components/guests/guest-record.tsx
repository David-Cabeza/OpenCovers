import { ArrowLeftIcon, MergeIcon, UserRoundXIcon } from "lucide-react";
import { useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { LoadError } from "@/components/load-error";
import { StaleNotice } from "@/components/stale-notice";
import { Button } from "@/components/ui/button";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useGuestBookings, useGuestRecord } from "@/hooks/use-guests";
import { useStaleMessage } from "@/hooks/use-stale-message";
import { useT } from "@/i18n";
import { isoDateIn, mediumDate } from "@/lib/date";
import { isApiError } from "@/lib/error-message";
import { GuestContact, guestName } from "./guest-contact";
import { GuestHistory, HISTORY_PAGE } from "./guest-history";
import { MergeDialog } from "./merge-dialog";
import { UnmergeDialog } from "./unmerge-dialog";

export type GuestDialog = { kind: "none" } | { kind: "merge" } | { kind: "unmerge"; mergedId: string };

export function GuestRecord({
  venueId,
  guestId,
  timeZone,
  admin,
  dialog,
  onDialog,
  onBack,
  onFocusRecord,
}: {
  venueId: string;
  guestId: string;
  timeZone: string | undefined;
  admin: boolean;
  dialog: GuestDialog;
  onDialog: (dialog: GuestDialog) => void;
  onBack: () => void;
  onFocusRecord: () => void;
}) {
  const t = useT();
  const record = useGuestRecord(venueId, guestId);
  const stale = useStaleMessage([record]);
  const [shown, setShown] = useState(HISTORY_PAGE);
  // An erased record keeps its last answer in the query, so the error is read before the data.
  const recordGone = isApiError(record.error, "guest_not_found");
  const ids = recordGone ? [] : (record.data?.reservations.map((r) => r.id).reverse() ?? []);
  const bookings = useGuestBookings(venueId, guestId, ids.slice(0, shown));
  const gone = recordGone || bookings.some((b) => isApiError(b.error, "guest_not_found"));

  function content() {
    if (gone) {
      return (
        <div role="alert">
          <EmptyState icon={UserRoundXIcon} title={t("errors.api.guest_not_found")} description={t("guests.record.goneHint")} />
        </div>
      );
    }
    if (!record.data) {
      return record.isError ? (
        <LoadError
          title={t("guests.record.loadFailed")}
          error={record.error}
          retrying={record.isRefetching}
          onRetry={() => void record.refetch()}
        />
      ) : (
        <Loading className="space-y-3">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-40 w-full" />
        </Loading>
      );
    }

    const guest = record.data;
    const close = () => onDialog({ kind: "none" });
    const day = (at: string) => mediumDate(isoDateIn(timeZone, new Date(at)));
    const facts = [
      [t("guests.record.bookings"), String(guest.visitCount)],
      [t("guests.record.firstBooking"), guest.firstVisitAt ? day(guest.firstVisitAt) : "—"],
      [t("guests.record.lastActivity"), day(guest.lastVisitAt)],
    ];

    return (
      <div className="space-y-6">
        <div className="space-y-3">
          <div>
            <h2 className="font-display text-2xl break-words">{guestName(guest)}</h2>
            <GuestContact guest={guest} />
          </div>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          {admin && (
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-11 whitespace-normal"
              onClick={() => onDialog({ kind: "merge" })}
            >
              <MergeIcon aria-hidden="true" /> {t("guests.merge.open")}
            </Button>
          )}
        </div>

        {guest.mergedGuests.length > 0 && (
          <section className="space-y-3">
            <div>
              <h3 className="font-semibold">{t("guests.merged.title")}</h3>
              <p className="text-sm text-muted-foreground">{t("guests.merged.description")}</p>
            </div>
            <ul className="space-y-2">
              {guest.mergedGuests.map((merged) => (
                <li key={merged.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <span className="block font-medium break-words">{guestName(merged)}</span>
                    <GuestContact guest={merged} className="text-muted-foreground" />
                  </div>
                  {admin && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={t("guests.merged.undoOf", { record: merged.email ?? merged.phone ?? guestName(merged) })}
                      onClick={() => onDialog({ kind: "unmerge", mergedId: merged.id })}
                    >
                      {t("guests.merged.undo")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <GuestHistory ids={ids} bookings={bookings} onShowMore={() => setShown((n) => n + HISTORY_PAGE)} />
        {admin && dialog.kind === "merge" && (
          <MergeDialog venueId={venueId} target={guest} timeZone={timeZone} onClose={close} />
        )}
        {admin && dialog.kind === "unmerge" && (
          <UnmergeDialog venueId={venueId} guest={guest} mergedId={dialog.mergedId} onClose={close} onFocusRecord={onFocusRecord} />
        )}
        <StaleNotice message={stale} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <Button data-slot="guest-back" type="button" variant="ghost" size="sm" className="-ml-2 scroll-mt-20 lg:hidden" onClick={onBack}>
        <ArrowLeftIcon aria-hidden="true" /> {t("guests.record.back")}
      </Button>
      {content()}
    </div>
  );
}
