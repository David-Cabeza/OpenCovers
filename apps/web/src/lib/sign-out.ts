import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query-client";
import { useUiStore } from "@/stores/ui-store";

/** Drops everything the app holds for the signed-in account, so the next account on this tab starts empty. */
export function forgetAccount() {
  queryClient.clear();
  useUiStore.setState({ venueId: null });
}

export async function signOut() {
  await authClient.signOut();
  forgetAccount();
}
