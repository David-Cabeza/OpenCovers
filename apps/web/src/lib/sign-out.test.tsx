import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@/lib/theme";
import { queryClient } from "@/lib/query-client";
import { toast } from "sonner";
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

const NOT_YOURS = "That venue is not available to your account. You are now in Venue of A.";

const NOW_IN_B = "You are now in Venue of B.";
const notices = () => screen.queryAllByText(/You are now in/);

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
afterEach(() => {
  act(() => void toast.dismiss());
  resetApiMocks();
});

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

const two = { venues: [A.venues[0], { ...A.venues[0], id: "vZ", name: "Venue of Z" }] };
const pending = { data: null, isPending: true, error: null, refetch: () => {} };
const address = () => new URLSearchParams(window.location.search).get("venue");

/** Leaves what a tab keeps, its address and the device's storage, then opens the app as a new page does. */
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

/** Signs in as `a`, who has two venues, and chooses the second. */
async function onTheSecondVenue() {
  mockApi({ "GET /v1/venues": { body: two } });
  auth.session = signedIn("a");
  const view = render(app());
  await screen.findByText("Agenda of vA");
  act(() => useUiStore.getState().setVenue("vZ"));
  await screen.findByText("Agenda of vZ");
  return view;
}

/** Everything the browser keeps for the app, as one text. */
const kept = () =>
  [localStorage, sessionStorage]
    .flatMap((storage) => Object.keys(storage).map((key) => `${key}=${storage.getItem(key)}`))
    .concat(window.location.href, document.cookie)
    .join("\n");

/** The fields `opencovers-ui` holds. The privacy page names them. */
const fields = () => Object.keys(JSON.parse(localStorage.getItem("opencovers-ui")!).state).sort();

describe("a reload", () => {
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

  it("keeps each tab's venue when another tab chose another one", async () => {
    mockApi({ "GET /v1/venues": { body: two } });
    auth.session = signedIn("a");
    render(app());
    await screen.findByText("Agenda of vA");
    // The other tab shares the storage, not the address.
    const stored = JSON.parse(localStorage.getItem("opencovers-ui")!);
    stored.state.venueId = "vZ";
    localStorage.setItem("opencovers-ui", JSON.stringify(stored));

    const view = await reload();
    auth.session = signedIn("a");
    view.rerender(app());
    await screen.findByText("Agenda of vA");
    expect(agendas).not.toContain("vZ");
  });

  it("keeps nothing that says which account it is, signed in or out", async () => {
    mockApi({ "GET /v1/venues": { body: A } });
    auth.session = signedIn("account-7f3k");
    const view = render(app());
    await screen.findByText("Agenda of vA");
    expect(kept()).not.toContain("account-7f3k");
    expect(fields()).toEqual(["floorSkin", "locale", "sidebarCollapsed", "venueId"]);

    auth.signOut = async () => {
      auth.session = signedOut;
    };
    await act(() => signOut());
    view.rerender(app());
    expect(kept()).not.toContain("account-7f3k");
    expect(kept()).not.toContain("vA");
  });

  it("starts the next account, which is not in that venue, on its own and says so", async () => {
    await onTheSecondVenue();
    const view = await reload();
    mockApi({ "GET /v1/venues": { body: B } });
    auth.session = signedIn("b");
    view.rerender(app());
    await screen.findByText("Agenda of vB");
    expect(agendas).not.toContain("vZ");
    expect(await screen.findByText(/That venue is not available to your account/)).toBeInTheDocument();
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

describe("the venue in the address", () => {
  it("is its identifier, and follows the choice", async () => {
    await onTheSecondVenue();
    expect(address()).toBe("vZ");
    expect(window.location.search).not.toContain("Venue");
  });

  it("opens from a copied link for someone who has that venue", async () => {
    window.history.replaceState(null, "", "/?venue=vZ&view=service");
    await useUiStore.persist.rehydrate();
    mockApi({ "GET /v1/venues": { body: two } });
    auth.session = signedIn("c");
    render(app());
    await screen.findByText("Agenda of vZ");
    expect(agendas).not.toContain("vA");
    expect(screen.queryByText(NOT_YOURS)).not.toBeInTheDocument();
  });

  it("opens the first of theirs, and says so, when it is not theirs or does not exist", async () => {
    window.history.replaceState(null, "", "/?venue=vX");
    await useUiStore.persist.rehydrate();
    const api = mockApi({ "GET /v1/venues": { body: A } });
    auth.session = signedIn("a");
    render(app());
    await screen.findByText("Agenda of vA");
    expect(await screen.findByText(NOT_YOURS)).toBeInTheDocument();
    expect(address()).toBe("vA");
    expect(agendas).not.toContain("vX");
    expect(api.requests.filter((r) => r.path.includes("vX"))).toEqual([]);
  });

  it("waits for the list being read before saying that a venue is not theirs", async () => {
    mockApi({ "GET /v1/venues": { body: A } });
    auth.session = signedIn("a");
    render(app());
    await screen.findByText("Agenda of vA");

    mockApi({ "GET /v1/venues": { body: two } });
    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: ["venues"] });
      useUiStore.getState().setVenue("vZ");
    });
    await screen.findByText("Agenda of vZ");
    expect(screen.queryByText(/not available to your account/)).not.toBeInTheDocument();
  });

  it.each([
    ["signing out", async () => {
      auth.signOut = async () => {
        auth.session = signedOut;
      };
      await act(() => signOut());
    }],
    ["the session running out", async () => {
      auth.session = signedOut;
    }],
  ])("goes away with %s, and going back does not bring it", async (_, leave) => {
    const view = await onTheSecondVenue();
    const before = window.location.pathname + window.location.search;
    await leave();
    view.rerender(app());
    expect(address()).toBeNull();

    act(() => {
      window.history.replaceState(null, "", before);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(address()).toBeNull();
    expect(screen.queryByText("Venue of Z")).not.toBeInTheDocument();
  });

  it("stays the current one after going back to an entry written with another", async () => {
    await onTheSecondVenue();
    act(() => {
      window.history.replaceState(null, "", "/?venue=vA");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(address()).toBe("vZ");
  });

  it("forgets the venue when the account changes with the page open, also one the next account has", async () => {
    const view = await onTheSecondVenue();
    mockApi({ "GET /v1/venues": { body: { venues: [B.venues[0], two.venues[1]] } } });
    auth.session = signedIn("b");
    view.rerender(app());
    await screen.findByText("Agenda of vB");
    expect(address()).toBe("vB");
  });
});

describe("signing in again on a tab", () => {
  const theirs = { venues: [B.venues[0], two.venues[1]] };

  it.each([
    ["signed out in another tab", async () => {
      auth.session = signedOut;
    }],
    ["signed out here", async () => {
      auth.signOut = async () => {
        auth.session = signedOut;
        mockApi({ "GET /v1/venues": { status: 401 } });
      };
      await act(() => signOut());
    }],
  ])("keeps the venue for the same person, who %s", async (_, leave) => {
    const view = await onTheSecondVenue();
    await leave();
    view.rerender(app());
    expect(address()).toBeNull();
    agendas.length = 0;

    mockApi({ "GET /v1/venues": { body: two } });
    auth.session = signedIn("a");
    view.rerender(app());
    await screen.findByText("Agenda of vZ");
    expect(agendas).not.toContain("vA");
    expect(address()).toBe("vZ");
    expect(notices()).toEqual([]);
    expect(kept()).not.toContain("a@example.com");
  });

  it("says which venue opens for another person, also when they have the one on screen before", async () => {
    const view = await onTheSecondVenue();
    auth.session = signedOut;
    view.rerender(app());
    mockApi({ "GET /v1/venues": { body: theirs } });
    auth.session = signedIn("b");
    view.rerender(app());
    await screen.findByText("Agenda of vB");
    expect(await screen.findByText(NOW_IN_B)).toBeInTheDocument();
  });

  it("says which venue opens when the account changes with the page open", async () => {
    const view = await onTheSecondVenue();
    mockApi({ "GET /v1/venues": { body: theirs } });
    auth.session = signedIn("b");
    view.rerender(app());
    expect(await screen.findByText(NOW_IN_B)).toBeInTheDocument();
  });

  it("says which venue opens after a reload without a session", async () => {
    await onTheSecondVenue();
    const view = await reload();
    auth.session = signedOut;
    view.rerender(app());
    auth.session = signedIn("a");
    view.rerender(app());
    await screen.findByText("Agenda of vA");
    expect(await screen.findByText("You are now in Venue of A.")).toBeInTheDocument();
  });

  it("says nothing to someone with one venue", async () => {
    mockApi({ "GET /v1/venues": { body: B } });
    auth.session = signedOut;
    const view = render(app());
    auth.session = signedIn("b");
    view.rerender(app());
    await screen.findByText("Agenda of vB");
    expect(notices()).toEqual([]);
  });

  it.each([
    ["the venue opened for them", "/"],
    ["that a venue is not theirs", "/?venue=vX"],
  ])("takes back the message about %s when they choose another", async (_, from) => {
    window.history.replaceState(null, "", from);
    await useUiStore.persist.rehydrate();
    mockApi({ "GET /v1/venues": { body: two } });
    auth.session = signedIn("a");
    render(app());
    await screen.findByText(/You are now in Venue of A/);
    act(() => useUiStore.getState().setVenue("vZ"));
    await waitFor(() => expect(notices()).toEqual([]));
  });
});
