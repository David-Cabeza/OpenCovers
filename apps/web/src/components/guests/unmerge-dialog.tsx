import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { refreshGuests } from "@/hooks/use-guests";
import { useT } from "@/i18n";
import { api, type GuestDetail } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { GuestContact, guestName } from "./guest-contact";

export function UnmergeDialog({
  venueId,
  guest,
  mergedId,
  onClose,
  onFocusRecord,
}: {
  venueId: string;
  guest: GuestDetail;
  mergedId: string;
  onClose: () => void;
  onFocusRecord: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  // Read from the record as it is now, so a merge undone or erased elsewhere is no longer named here.
  const merged = guest.mergedGuests.find((g) => g.id === mergedId);
  const undone = useRef(false);
  const unmerge = useMutation({
    // As in the merge: the answer is a whole guest record.
    gcTime: 0,
    mutationFn: () => api.unmergeGuest(venueId, mergedId),
    onSuccess: () => {
      undone.current = true;
      toast.success(t("guests.unmerge.done"));
      refreshGuests(queryClient, venueId, guest.id, mergedId);
      onClose();
    },
    onError: () => refreshGuests(queryClient, venueId, guest.id, mergedId),
  });

  return (
    <ConfirmDialog
      open
      title={t("guests.unmerge.title")}
      description={
        <div className="space-y-2 break-words">
          {merged && (
            <>
              <p>{t("guests.unmerge.description", { name: guestName(merged) })}</p>
              <GuestContact guest={merged} />
            </>
          )}
          {unmerge.error && (
            <p role="alert" className="text-destructive">
              {errorMessage(unmerge.error, t("guests.unmerge.failed"))}
            </p>
          )}
        </div>
      }
      confirmLabel={t("guests.merged.undo")}
      keepLabel={t("common.cancel")}
      pending={unmerge.isPending}
      onConfirm={() => unmerge.mutate()}
      onClose={onClose}
      onCloseAutoFocus={(event) => {
        // The button that opened this leaves with the row, so the focus goes to the record.
        if (!undone.current && merged) return;
        event.preventDefault();
        onFocusRecord();
      }}
    />
  );
}
