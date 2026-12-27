import { useEffect, useState } from "react";
import { ServerUnreachable } from "@/components/auth/server-unreachable";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { AuthScreen } from "@/components/auth/auth-screen";
import { InviteGate } from "@/components/auth/invite-screen";
import { Dashboard } from "@/components/dashboard";
import { isAppPath, NotFound } from "@/components/not-found";
import { useAccountMessages } from "@/hooks/use-account-messages";
import { useVenueInAddress } from "@/hooks/use-tab-venue";
import { authClient } from "@/lib/auth-client";
import { takeInviteToken } from "@/lib/invite-link";
import { forgetAccount } from "@/lib/sign-out";

export default function App({ inviteToken = null }: { inviteToken?: string | null }) {
  const { data: session, isPending, error, refetch } = authClient.useSession();
  const [token, setToken] = useState(inviteToken);
  // Another account may have signed in: drop the last one's data before anything below can read it.
  const userId = session?.user.id ?? null;
  const [lastUserId, setLastUserId] = useState(userId);
  if (userId && userId !== lastUserId) {
    setLastUserId(userId);
    // The first account a page reads is the one that keeps its venue across a reload.
    if (lastUserId) forgetAccount();
  }
  useAccountMessages(userId);
  useVenueInAddress(userId ? "in" : !isPending && !error ? "out" : "unknown");
  // An invitation opens from any path, as it always has.
  const [unknownPath, setUnknownPath] = useState(() => !inviteToken && !isAppPath(window.location.pathname));

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    const onHashChange = () => {
      const next = takeInviteToken();
      if (!next) return;
      setToken(next);
      setUnknownPath(false);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  if (unknownPath) return <NotFound />;

  if (isPending) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Loading><Skeleton className="h-10 w-64" /></Loading>
      </div>
    );
  }

  // Not signed in and the session could not be read: the server did not answer, which is not the same as signed out.
  if (!session && error) return <ServerUnreachable onRetry={() => void refetch()} />;

  if (token) {
    return <InviteGate token={token} signedIn={Boolean(session)} onDone={() => setToken(null)} />;
  }

  return session ? <Dashboard /> : <AuthScreen />;
}
