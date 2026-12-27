import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query-client";
import { useUiStore } from "@/stores/ui-store";

/** Drops everything the app holds for the signed-in account, so the next account on this tab starts empty. */
function forgetAccount() {
  queryClient.clear();
  useUiStore.setState({ venueId: null });
}

/** The app is now this account's. Another one's data goes; the same one keeps its venue, also across a reload. */
export function takeAccount(userId: string) {
  const { accountId } = useUiStore.getState();
  if (accountId === userId) return;
  if (accountId !== null) forgetAccount();
  useUiStore.setState({ accountId: userId });
}

export async function signOut() {
  await authClient.signOut();
  forgetAccount();
}
