import { toast } from "sonner";
import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query-client";
import { useUiStore } from "@/stores/ui-store";

/** Drops everything the app holds for the signed-in account, so the next account on this tab starts empty. */
export function forgetAccount() {
  queryClient.clear();
  // A message about a write in doubt names a guest, and can send it again.
  toast.dismiss();
  useUiStore.setState({ venueId: null });
}

export async function signOut() {
  await authClient.signOut();
  forgetAccount();
}
