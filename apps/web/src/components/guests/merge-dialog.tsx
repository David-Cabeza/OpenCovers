import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { refreshGuests, useGuestRecord } from "@/hooks/use-guests";
import { useT } from "@/i18n";
import { api, type GuestDetail } from "@/lib/api";
import { errorMessage, isApiError } from "@/lib/error-message";
import { guestSearch, type GuestSearch } from "@/lib/guest-search";
import { GuestContact, guestName } from "./guest-contact";
import { GuestResults } from "./guest-results";
import { GuestSearchForm } from "./guest-search-form";

/** Merges a duplicate into `target`: find it, then confirm what moves. */
export function MergeDialog({
  venueId,
  target,
  timeZone,
  onClose,
}: {
  venueId: string;
  target: GuestDetail;
  timeZone: string | undefined;
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState<GuestSearch>(() => guestSearch(target.name));
  const [sourceId, setSourceId] = useState<string | null>(null);
  // One key for each pair, so trying again after a lost answer applies the merge once.
  const keys = useRef(new Map<string, string>());
  const merge = useMutation({
    // The answer is a whole guest record, which must not stay in the mutation cache after the screen.
    gcTime: 0,
    mutationFn: (source: string) => {
      const key = keys.current.get(source) ?? crypto.randomUUID();
      keys.current.set(source, key);
      return api.mergeGuest(venueId, source, target.id, key);
    },
    onSuccess: (_, source) => {
      toast.success(t("guests.merge.done"));
      // Removed, not read again: the record that was merged away now answers guest_not_found.
      queryClient.removeQueries({ queryKey: ["guest", venueId, source] });
      refreshGuests(queryClient, venueId, target.id);
      onClose();
    },
    onError: (_, source) => refreshGuests(queryClient, venueId, target.id, source),
  });
  const choose = (guestId: string | null) => {
    merge.reset();
    setSourceId(guestId);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !merge.isPending && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>{t("guests.merge.title")}</DialogTitle>
          <DialogDescription className="break-words">
            {sourceId === null ? t("guests.merge.find", { name: guestName(target) }) : t("guests.merge.review")}
          </DialogDescription>
        </DialogHeader>
        {sourceId === null ? (
          <div className="space-y-4">
            <GuestSearchForm search={search} onSearch={setSearch} />
            <GuestResults
              venueId={venueId}
              search={search}
              timeZone={timeZone}
              excludeId={target.id}
              onSelect={choose}
              empty={<p className="text-sm text-muted-foreground">{t("guests.merge.none")}</p>}
            />
          </div>
        ) : (
          <Confirmation
            venueId={venueId}
            target={target}
            sourceId={sourceId}
            pending={merge.isPending}
            error={merge.error}
            onAnother={() => choose(null)}
            onConfirm={() => merge.mutate(sourceId)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Confirmation({
  venueId,
  target,
  sourceId,
  pending,
  error,
  onAnother,
  onConfirm,
}: {
  venueId: string;
  target: GuestDetail;
  sourceId: string;
  pending: boolean;
  error: Error | null;
  onAnother: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const source = useGuestRecord(venueId, sourceId);
  const gone = isApiError(source.error, "guest_not_found");
  const duplicate = gone ? undefined : source.data;

  return (
    <div className="space-y-4 text-sm">
      {gone ? (
        <p role="alert">{t("errors.api.guest_not_found")}</p>
      ) : duplicate ? (
        <>
          <dl className="space-y-3">
            {[
              [t("guests.merge.stays"), target] as const,
              [t("guests.merge.goes"), duplicate] as const,
            ].map(([label, guest]) => (
              <div key={guest.id} className="rounded-lg border px-3 py-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>
                  <span className="block font-medium break-words">{guestName(guest)}</span>
                  <GuestContact guest={guest} />
                </dd>
              </div>
            ))}
          </dl>
          <p>{t("guests.merge.moves", { count: duplicate.visitCount })}</p>
          <p>{t("guests.merge.later")}</p>
          <p>{t("guests.merge.reversible")}</p>
        </>
      ) : source.isError ? (
        <LoadError compact title={t("guests.record.loadFailed")} error={source.error} onRetry={() => void source.refetch()} />
      ) : (
        <Loading>
          <Skeleton className="h-40 w-full" />
        </Loading>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {errorMessage(error, t("guests.merge.failed"))}
        </p>
      )}
      <DialogFooter>
        {/* The row that was pressed is gone, so the focus comes here. */}
        <Button type="button" variant="outline" autoFocus disabled={pending} onClick={onAnother}>
          {t("guests.merge.another")}
        </Button>
        <Button type="button" disabled={!duplicate || pending} onClick={onConfirm}>
          {pending ? t("guests.merge.pending") : t("guests.merge.confirm")}
        </Button>
      </DialogFooter>
    </div>
  );
}
