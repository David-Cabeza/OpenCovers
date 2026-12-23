import { ArrowLeftIcon, UserRoundXIcon } from "lucide-react";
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

export function GuestRecord({
  venueId,
  guestId,
  timeZone,
  onBack,
}: {
  venueId: string;
  guestId: string;
  timeZone: string | undefined;
  onBack: () => void;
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

  const back = (
    <Button data-slot="guest-back" type="button" variant="ghost" size="sm" className="-ml-2 scroll-mt-20 lg:hidden" onClick={onBack}>
      <ArrowLeftIcon aria-hidden="true" /> {t("guests.record.back")}
    </Button>
  );

  if (gone) {
    return (
      <div className="space-y-4">
        {back}
        <div role="alert">
          <EmptyState icon={UserRoundXIcon} title={t("errors.api.guest_not_found")} description={t("guests.record.goneHint")} />
        </div>
      </div>
    );
  }
  if (!record.data) {
    return (
      <div className="space-y-4">
        {back}
        {record.isError ? (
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
        )}
      </div>
    );
  }

  const guest = record.data;
  const day = (at: string) => mediumDate(isoDateIn(timeZone, new Date(at)));
  const facts = [
    [t("guests.record.bookings"), String(guest.visitCount)],
    [t("guests.record.firstBooking"), guest.firstVisitAt ? day(guest.firstVisitAt) : "—"],
    [t("guests.record.lastActivity"), day(guest.lastVisitAt)],
  ];

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        {back}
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
      </div>

      {guest.mergedGuests.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold">{t("guests.merged.title")}</h3>
          <ul className="space-y-2">
            {guest.mergedGuests.map((merged) => (
              <li key={merged.id} className="rounded-lg border bg-card px-3 py-2 text-sm">
                <span className="block font-medium break-words">{guestName(merged)}</span>
                <GuestContact guest={merged} className="text-muted-foreground" />
              </li>
            ))}
          </ul>
        </section>
      )}

      <GuestHistory ids={ids} bookings={bookings} onShowMore={() => setShown((n) => n + HISTORY_PAGE)} />
      <StaleNotice message={stale} />
    </div>
  );
}
