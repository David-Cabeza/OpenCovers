import { getGlobalBroadcastChannel } from "better-auth/client";
import { authClient } from "@/lib/auth-client";
import { queryClient } from "@/lib/query-client";
import { useUiStore } from "@/stores/ui-store";

/** Drops everything the app holds for the signed-in account, so the next account on this tab starts empty. */
export function forgetAccount() {
  queryClient.clear();
  useUiStore.setState({ venueId: null });
}

// A browser can keep a page that was left in memory, and show it on Back as it was. Chrome and Firefox drop a kept page
// when a message reaches a channel it has open, so every page opens this one. Hiding the page as it comes back is
// too late there: the browser paints the kept picture before the page runs.
const accountChanges = new BroadcastChannel("opencovers-account");

/** What the auth client last told the other tabs. It writes a new one on every sign-out. */
function lastAccountChange() {
  try {
    return localStorage.getItem("better-auth.message");
  } catch {
    return null;
  }
}
let known = lastAccountChange();

/** Another account can be next in this browser: no page kept for Back may show what the last one saw. */
export function dropKeptPages() {
  accountChanges.postMessage(null);
  getGlobalBroadcastChannel().post({ event: "session", data: { trigger: "getSession" }, clientId: crypto.randomUUID() });
  known = lastAccountChange();
}

// For a browser that keeps the page all the same (Safari).
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || lastAccountChange() === known) return;
  document.documentElement.hidden = true;
  window.location.reload();
});

export async function signOut() {
  await authClient.signOut();
  forgetAccount();
  dropKeptPages();
}
