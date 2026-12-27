import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { signOut } from "@/lib/sign-out";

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
  useUiStore.setState(useUiStore.getInitialState(), true);
  useUiStore.setState({ locale: "en" });
  agendas.length = 0;
  auth.signOut = async () => {};
});
afterEach(resetApiMocks);

describe("one account's data in the next account's session", () => {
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

describe("a reload", () => {
  const two = { venues: [A.venues[0], { ...A.venues[0], id: "vZ", name: "Venue of Z" }] };
  const pending = { data: null, isPending: true, error: null, refetch: () => {} };

  /** Leaves what a page keeps on the device, then opens the app as a new page does: the session is not read yet. */
  async function reload() {
    cleanup();
    const stored = localStorage.getItem("opencovers-ui")!;
    queryClient.clear();
    useUiStore.setState(useUiStore.getInitialState(), true);
    localStorage.setItem("opencovers-ui", stored);
    await useUiStore.persist.rehydrate();
    agendas.length = 0;
    auth.session = pending;
    return render(app());
  }

  async function onTheSecondVenue() {
    mockApi({ "GET /v1/venues": { body: two } });
    auth.session = signedIn("a");
    render(app());
    await screen.findByText("Agenda of vA");
    act(() => useUiStore.getState().setVenue("vZ"));
    await screen.findByText("Agenda of vZ");
  }

  it("keeps the venue the person chose, also a second time", async () => {
    await onTheSecondVenue();
    for (let i = 0; i < 2; i++) {
      const view = await reload();
      auth.session = signedIn("a");
      view.rerender(app());
      await screen.findByText("Agenda of vZ");
      expect(agendas).not.toContain("vA");
    }
  });

  it("forgets it when another account comes in, also one that has that venue", async () => {
    await onTheSecondVenue();
    const view = await reload();
    mockApi({ "GET /v1/venues": { body: { venues: [B.venues[0], two.venues[1]] } } });
    auth.session = signedIn("b");
    view.rerender(app());
    await screen.findByText("Agenda of vB");
    expect(agendas).not.toContain("vZ");
  });

  it("forgets it when the session ran out and another account signs in after the reload", async () => {
    await onTheSecondVenue();
    const view = await reload();
    auth.session = signedOut;
    view.rerender(app());
    mockApi({ "GET /v1/venues": { body: { venues: [B.venues[0], two.venues[1]] } } });
    auth.session = signedIn("b");
    view.rerender(app());
    await screen.findByText("Agenda of vB");
  });
});
