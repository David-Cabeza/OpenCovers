import { MutationCache, QueryCache, QueryClient, type Query } from "@tanstack/react-query";
import { isServerUnreachable } from "@/lib/server-status";
import { useServerStatus } from "@/stores/server-status";

// Any request that fails because the server cannot be reached marks it as down, and any request that gets an answer
// marks it as up, helpers aside, so the banner follows what the app actually sees.
const markDown = (err: unknown) => {
  if (isServerUnreachable(err)) useServerStatus.getState().setDown(true);
};
const markUp = () => {
  if (useServerStatus.getState().down) useServerStatus.getState().setDown(false);
};

/** For a read that only helps another one: the banner follows the reads it helps, so losing it says nothing. */
export const HELPER = { helper: true };
const counts = (query: Query<unknown, unknown, unknown>) => query.meta?.helper !== true;

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err, query) => counts(query) && markDown(err),
    onSuccess: (_data, query) => counts(query) && markUp(),
  }),
  mutationCache: new MutationCache({ onError: markDown, onSuccess: markUp }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
