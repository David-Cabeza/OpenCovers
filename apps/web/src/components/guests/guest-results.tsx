import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, type ReactNode, type Ref } from "react";
import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useGuestList } from "@/hooks/use-guests";
import { useT } from "@/i18n";
import type { GuestSummary } from "@/lib/api";
import { isoDateIn, mediumDate } from "@/lib/date";
import { isApiError } from "@/lib/error-message";
import type { GuestSearch } from "@/lib/guest-search";
import { GuestContact, guestName } from "./guest-contact";

/** The guests a search matches, a page at a time, each one a button that picks it. */
export function GuestResults({
  venueId,
  search,
  timeZone,
  current,
  excludeId,
  empty,
  onSelect,
}: {
  venueId: string;
  search: GuestSearch;
  timeZone: string | undefined;
  current?: string | null;
  excludeId?: string;
  empty: ReactNode;
  onSelect: (guestId: string) => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const list = useGuestList(venueId, search);
  const [asked, setAsked] = useState<number | null>(null);
  const guests = (list.data?.pages.flatMap((page) => page.guests) ?? []).filter((guest) => guest.id !== excludeId);
  const cannotContinue = list.data !== undefined && isApiError(list.error, "invalid_request");

  // The button that asked for rows can be gone when they arrive (the last page), and the keyboard focus with it.
  const takeFocus = useCallback((row: HTMLButtonElement | null) => {
    if (row && document.activeElement === document.body) row.focus();
  }, []);
  const more = () => {
    setAsked(guests.length);
    void list.fetchNextPage();
  };
  const restart = () => {
    setAsked(0);
    void queryClient.resetQueries({ queryKey: ["guests", venueId, search] });
  };

  if (list.isPending) {
    return (
      <Loading className="space-y-2">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </Loading>
    );
  }
  if (!list.data) {
    return (
      <LoadError
        title={t("guests.list.loadFailed")}
        error={list.error}
        retrying={list.isRefetching}
        onRetry={() => void list.refetch()}
      />
    );
  }
  return (
    <div className="space-y-3">
      {guests.length === 0 && !list.hasNextPage ? (
        empty
      ) : (
        <ul className="space-y-2">
          {guests.map((guest, i) => (
            <li key={guest.id}>
              <GuestRow
                ref={i === asked ? takeFocus : undefined}
                guest={guest}
                timeZone={timeZone}
                current={guest.id === current}
                onSelect={onSelect}
              />
            </li>
          ))}
        </ul>
      )}
      {cannotContinue ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>{t("guests.list.cannotContinue")}</p>
          <Button type="button" variant="outline" onClick={restart}>
            {t("guests.list.restart")}
          </Button>
        </div>
      ) : list.isFetchNextPageError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          {t("guests.list.moreFailed")}
          <Button type="button" variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={more}>
            {t("common.tryAgain")}
          </Button>
        </div>
      ) : list.hasNextPage ? (
        <Button type="button" variant="outline" className="w-full" disabled={list.isFetchingNextPage} onClick={more}>
          {t("guests.list.more")}
        </Button>
      ) : null}
    </div>
  );
}

function GuestRow({
  ref,
  guest,
  timeZone,
  current,
  onSelect,
}: {
  ref?: Ref<HTMLButtonElement>;
  guest: GuestSummary;
  timeZone: string | undefined;
  current: boolean;
  onSelect: (guestId: string) => void;
}) {
  const t = useT();
  return (
    <button
      ref={ref}
      type="button"
      data-guest-row={guest.id}
      aria-current={current ? "true" : undefined}
      onClick={() => onSelect(guest.id)}
      className="block min-h-11 w-full min-w-0 rounded-lg border bg-card px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-current:border-primary aria-current:bg-accent"
    >
      <span className="block font-medium break-words">{guestName(guest)}</span>
      <GuestContact guest={guest} className="text-sm text-muted-foreground" />
      <span className="block text-xs text-muted-foreground">
        {t("guests.lastActivityOn", { date: mediumDate(isoDateIn(timeZone, new Date(guest.lastVisitAt))) })}
      </span>
    </button>
  );
}
