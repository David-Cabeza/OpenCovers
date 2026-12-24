import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@/lib/theme";
import { queryClient } from "@/lib/query-client";
import { Toaster } from "@/components/ui/sonner";
import { mockApi, resetApiMocks } from "@/test/mock-api";
import { useUiStore } from "@/stores/ui-store";

const auth = vi.hoisted(() => ({
  session: { data: null, isPending: false, error: null, refetch: () => {} } as Record<string, unknown>,
  signOut: async () => {},
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: () => auth.session, signOut: () => auth.signOut() },
}));

// Every agenda the screen draws, in order, so a test can say which venue's rows were ever shown.
const agendas = vi.hoisted(() => [] as string[]);
vi.mock("@/components/service/service-view", () => ({
  ServiceView: ({ venueId }: { venueId: string }) => {
    agendas.push(venueId);
    return <p>Agenda of {venueId}</p>;
  },
}));

import App from "@/App";
import { toast } from "sonner";
import { forgetAccount, signOut } from "@/lib/sign-out";

const A = { venues: [{ id: "vA", name: "Venue of A", timezone: "Europe/Madrid", role: "admin" }] };
const B = { venues: [{ id: "vB", name: "Venue of B", timezone: "Europe/Madrid", role: "reader" }] };

const signedIn = (id: string) => ({ data: { user: { id, email: `${id}@example.com` } }, isPending: false, error: null, refetch: () => {} });
const signedOut = { data: null, isPending: false, error: null, refetch: () => {} };

const app = () => (
  <ThemeProvider>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster />
    </QueryClientProvider>
  </ThemeProvider>
);

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  queryClient.clear();
  useUiStore.setState({ venueId: null });
  agendas.length = 0;
  auth.signOut = async () => {};
});
afterEach(resetApiMocks);

describe("one account's data in the next account's session", () => {
  it("does not keep the messages, which can name a guest and send a booking again", async () => {
    mockApi({ "GET /v1/venues": { body: A } });
    auth.session = signedIn("a");
    render(app());
    act(() => void toast.error("We do not know if it was saved: Jane"));
    await screen.findByText(/Jane/);
    act(forgetAccount);
    await waitFor(() => expect(screen.queryByText(/Jane/)).not.toBeInTheDocument());
  });

  it("B, signing in on the tab A signed out of, sees only B's venue and asks for it", async () => {
    const consoleError = vi.spyOn(console, "error");
    mockApi({ "GET /v1/venues": { body: A } });
    auth.session = signedIn("a");
    const view = render(app());
    await screen.findByText("Agenda of vA");

    auth.session = signedOut;
    view.rerender(app());
    expect(screen.getByRole("heading", { name: "OpenCovers" })).toBeInTheDocument();

    const api = mockApi({ "GET /v1/venues": { body: B } });
    agendas.length = 0;
    auth.session = signedIn("b");
    view.rerender(app());
    expect(screen.queryByText("Venue of A")).not.toBeInTheDocument();
    await screen.findByText("Agenda of vB");

    expect(agendas).not.toContain("vA");
    expect(screen.queryByText("Venue of A")).not.toBeInTheDocument();
    expect(document.title).not.toContain("Venue of A");
    expect(api.calls("GET", "/v1/venues")).toHaveLength(1);
    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/Cannot update a component/);
    consoleError.mockRestore();
  });

  it("keeps the cache when the session is read again for the same account", async () => {
    const api = mockApi({ "GET /v1/venues": { body: A } });
    auth.session = signedIn("a");
    const view = render(app());
    await screen.findByText("Agenda of vA");

    auth.session = signedIn("a");
    view.rerender(app());
    expect(screen.getByText("Agenda of vA")).toBeInTheDocument();
    expect(queryClient.getQueryData(["venues"])).toEqual(A);
    expect(api.calls("GET", "/v1/venues")).toHaveLength(1);
  });

  it("signing out forgets the cached data and the chosen venue", async () => {
    mockApi({ "GET /v1/venues": { body: A } });
    auth.session = signedIn("a");
    const view = render(app());
    await screen.findByText("Agenda of vA");
    expect(useUiStore.getState().venueId).toBe("vA");

    // Once signed out the server answers nothing for the old session.
    auth.signOut = async () => {
      auth.session = signedOut;
      mockApi({ "GET /v1/venues": { status: 401 } });
    };
    await act(() => signOut());
    view.rerender(app());

    expect(screen.getByRole("heading", { name: "OpenCovers" })).toBeInTheDocument();
    expect(queryClient.getQueryCache().getAll().filter((q) => q.state.data !== undefined)).toEqual([]);
    expect(useUiStore.getState().venueId).toBeNull();
  });
});
