import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import { queryClient } from "@/lib/query-client";
import { ThemeProvider } from "@/lib/theme";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, resetApiMocks, type MockResponse } from "@/test/mock-api";

const auth = vi.hoisted(() => ({
  session: { data: null, isPending: false, error: null, refetch: () => {} } as Record<string, unknown>,
}));
vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => auth.session, signOut: async () => {} } }));

// The dashboard, reduced to the dialog that sends a booking.
vi.mock("@/components/dashboard", async () => {
  const { useState } = await import("react");
  const { WalkInDialog } = await import("@/components/reservation/walk-in-dialog");
  return {
    Dashboard: () => {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <WalkInDialog venueId="v1" open={open} onOpenChange={setOpen} />
        </>
      );
    },
  };
});

import App from "@/App";

const signedIn = (id: string) => ({ data: { user: { id } }, isPending: false, error: null, refetch: () => {} });
const signedOut = { data: null, isPending: false, error: null, refetch: () => {} };
const LEFT = "When the session ended, a reservation was left unconfirmed. Look in the agenda after you sign in.";

/** The messages there are each time a screen is about to be painted. */
const painted: number[] = [];
function Paint() {
  useLayoutEffect(() => void painted.push(toast.getToasts().length));
  return null;
}

const app = () => (
  <ThemeProvider>
    <QueryClientProvider client={queryClient}>
      <App />
      <Paint />
      <Toaster />
    </QueryClientProvider>
  </ThemeProvider>
);
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));

describe("messages that name a guest, when the account leaves", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    queryClient.clear();
    useUiStore.setState({ venueId: null });
  });
  afterEach(() => {
    cleanup();
    resetApiMocks();
  });

  /** Sends a walk-in for Ana and leaves its answer to `answer`. */
  async function setup() {
    let settleAnswer: (answer: MockResponse | Error) => void = () => {};
    const answered = new Promise<MockResponse | Error>((resolve) => (settleAnswer = resolve));
    mockApi({});
    const others = globalThis.fetch;
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return others(url, init);
      posts.push(new Headers(init.headers).get("Idempotency-Key")!);
      const answer = await answered;
      if (answer instanceof Error) throw answer;
      return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: { "Content-Type": "application/json" } });
    });
    auth.session = signedIn("a");
    const view = render(app());
    /** What a person can read, looked at every time it changes, so that a name shown for a moment counts. */
    const seen: string[] = [];
    const look = new MutationObserver(() => seen.push(document.body.textContent ?? ""));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.change(await screen.findByLabelText("Guest name"), { target: { value: "Ana" } });
    fireEvent.click(screen.getByRole("button", { name: "Seat guest" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    return {
      close: () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })),
      answer: (answer: MockResponse | Error) => act(async () => settleAnswer(answer)),
      session: (session: Record<string, unknown>) => {
        auth.session = session;
        view.rerender(app());
        look.observe(document.body, { subtree: true, childList: true, characterData: true });
        seen.push(document.body.textContent ?? "");
      },
      names: () => seen.filter((text) => text.includes("Ana")),
    };
  }

  it.each([
    ["with the message on screen", async ({ close, answer }: Awaited<ReturnType<typeof setup>>) => {
      await answer(new TypeError("Failed to fetch"));
      close();
      await screen.findByText(/We do not know if it was saved: Ana/);
    }],
    ["with the message taken away", async ({ close, answer }: Awaited<ReturnType<typeof setup>>) => {
      await answer(new TypeError("Failed to fetch"));
      close();
      await screen.findByText(/We do not know if it was saved: Ana/);
      act(() => void toast.dismiss());
      await settle();
    }],
    ["the moment the message is made", async ({ close }: Awaited<ReturnType<typeof setup>>) => close()],
    ["with the dialog open and its answer still to come", async () => {}],
  ])("shows no name on the sign-in screen, %s", async (_, before) => {
    const view = await setup();
    await before(view);
    view.session(signedOut);
    expect(screen.getByRole("heading", { name: "OpenCovers" })).toBeInTheDocument();
    expect(await screen.findByText(LEFT)).toBeInTheDocument();
    await settle();
    expect(view.names()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
  });

  it("has taken every message away when the sign-in screen is painted", async () => {
    const view = await setup();
    await view.answer(new TypeError("Failed to fetch"));
    await screen.findByText(/We do not know if it was saved: Ana/);
    painted.length = 0;
    view.session(signedOut);
    expect(painted[0]).toBe(0);
  });

  it("stays silent for the other messages of the app after its notice", async () => {
    const view = await setup();
    view.session(signedOut);
    await screen.findByText(LEFT);
    act(() => void toast.success("Ana is now at Table 1"));
    await settle();
    expect(view.names()).toEqual([]);
  });

  it.each([
    ["saved", { body: { id: "r1", status: "seated", tables: [] } }],
    ["refused", { status: 409, body: { code: "slot_taken" } }],
    ["lost", new TypeError("Failed to fetch")],
  ])("shows nothing of an answer that comes after leaving: %s", async (_, late) => {
    const view = await setup();
    view.close();
    view.session(signedOut);
    await screen.findByText(LEFT);
    await view.answer(late);
    await settle();
    expect(view.names()).toEqual([]);
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
  });

  it.each([
    ["nobody signed in", signedOut, 1],
    ["another account in by then", signedIn("b"), 0],
  ])("says nothing five seconds after leaving either, with %s", async (_, session, notices) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const view = await setup();
    view.session(session);
    await act(async () => vi.advanceTimersByTime(6000));
    expect(view.names()).toEqual([]);
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(notices);
    cleanup();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it("keeps the notice for the same person, and shows another account nothing", async () => {
    const view = await setup();
    view.close();
    view.session(signedOut);
    await screen.findByText(LEFT);
    view.session(signedIn("a"));
    await settle();
    expect(screen.getByText(LEFT)).toBeInTheDocument();
    view.session(signedOut);
    view.session(signedIn("b"));
    await view.answer({ body: { id: "r1", status: "seated", tables: [] } });
    await settle();
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
    expect(view.names()).toEqual([]);
  });

  it("shows another account nothing when it comes in without the sign-in screen", async () => {
    const view = await setup();
    view.close();
    view.session(signedIn("b"));
    await view.answer(new TypeError("Failed to fetch"));
    await settle();
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
    expect(view.names()).toEqual([]);
  });

  it("says nothing on leaving when nothing was in doubt, and lets later messages through once signed in", async () => {
    const view = await setup();
    await view.answer({ body: { id: "r1", status: "seated", tables: [] } });
    await screen.findByText("Guest seated");
    view.session(signedOut);
    act(() => void toast.success("Ana is now at Table 1"));
    await settle();
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
    view.session(signedIn("a"));
    act(() => void toast.success("Hello"));
    expect(await screen.findByText("Hello")).toBeInTheDocument();
  });
});
