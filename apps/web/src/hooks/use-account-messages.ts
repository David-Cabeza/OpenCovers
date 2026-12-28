import { useEffect, useLayoutEffect } from "react";
import { leaveBookingWrites } from "@/hooks/use-booking-write";
import { leaveWrites } from "@/hooks/use-keyed-write";
import { closeToasts, openToasts, showNotices, useAccountToasts } from "@/lib/account-toasts";

/** Ties the messages and the writes in doubt to the signed-in account. */
export function useAccountMessages(userId: string | null) {
  // In the layout phase: before the sign-in screen is painted, and before the dialogs that go away with the account
  // tell of what they leave in doubt.
  useLayoutEffect(() => {
    if (!userId) return;
    openToasts(userId);
    return () => closeToasts([...new Set([...leaveWrites(), ...leaveBookingWrites()])]);
  }, [userId]);
}

/** The key that starts the Toaster again when the account changes. */
export function useToasterEpoch() {
  const epoch = useAccountToasts((s) => s.epoch);
  useEffect(showNotices, [epoch]);
  return epoch;
}
