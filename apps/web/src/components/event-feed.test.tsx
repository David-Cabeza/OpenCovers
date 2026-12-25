import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/query-client";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";
import { useServerStatus } from "@/stores/server-status";
import { useUiStore } from "@/stores/ui-store";

vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { email: "ana@example.com" } } }), signOut: vi.fn() },
}));

import { Dashboard } from "./dashboard";

const EVENTS = "/v1/venues/v1/events";
const AGENDA = "/v1/venues/v1/agenda";
const FLOOR = "/v1/venues/v1/floor";

const booking = (id: string, name: string, time = "20:30", overrides = {}) => ({
  id,
  date: "2026-11-27",
  time,
  service: "dinner",
  partySize: 2,
  status: "booked",
  version: 1,
  bookedVia: "staff",
  guest: { name },
  ...overrides,
});

const refused = (status: number, code: string): MockResponse => ({ status, body: { code } });

/** A server with a feed that works by cursor, as the engine's: a venue's events are numbered from 1. */
function server(venues = ["v1"]) {
  const state = {
    events: Object.fromEntries(venues.map((v) => [v, 0])),
    reservations: [booking("r1", "Ana")],
    occupied: false,
    role: "admin",
    /** Answers the feed in place of the engine. */
    feed: null as ((query: URLSearchParams) => MockResponse | null) | null,
  };
  const feed = (venue: string) => (req: { path: string }): MockResponse => {
    const query = new URLSearchParams(req.path.split("?")[1]);
    const instead = state.feed?.(query);
    if (instead) return instead;
    const after = Number(query.get("cursor")?.split(":")[1] ?? 0);
    const upTo = Math.min(state.events[venue], after + Number(query.get("limit") ?? 100));
    const events = Array.from({ length: upTo - after }, (_, n) => ({ id: String(after + n + 1) }));
    return { body: { events, nextCursor: `${venue}:${upTo}` } };
  };
  const api = mockApi({
    "GET /v1/venues": () => ({
      body: { venues: venues.map((id) => ({ id, name: id, timezone: "Europe/Madrid", role: state.role })) },
    }),
    ...Object.fromEntries(
      venues.flatMap((v) => [
        [`GET /v1/venues/${v}/config`, { body: { dayChangeTime: "00:00" } }],
        [`GET /v1/venues/${v}/events`, feed(v)],
        [`GET /v1/venues/${v}/agenda`, () => ({ body: { reservations: state.reservations } })],
        [`GET /v1/venues/${v}/reservations/search`, { body: { reservations: [] } }],
        [`GET /v1/venues/${v}/tables`, { body: { tables: [] } }],
        [`GET /v1/venues/${v}/services`, { body: { services: [] } }],
        [`GET /v1/venues/${v}/waitlist`, { body: { entries: [] } }],
        [`GET /v1/venues/${v}/floor-items`, { body: { items: [] } }],
        [`GET /v1/venues/${v}/floor`, () => ({
          body: {
            tables: [
              {
                id: "t1", name: "Table 1", seats: 2, zone: "", shape: "round", posX: 0, posY: 0, rotation: 0,
                occupied: state.occupied,
                ...(state.occupied ? { reservationId: "r2", guestName: "Berta", partySize: 2 } : {}),
              },
            ],
          },
        })],
      ]),
    ),
  });
  /** Someone books from another device. */
  const book = (name: string, venue = "v1") => {
    state.reservations = [...state.reservations, booking(`r${state.reservations.length + 1}`, name, "21:00")];
    state.events[venue] += 1;
  };
  return { state, api, book, reads: (path: string) => api.calls("GET", path).length };
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });

async function open(view = "agenda") {
  window.history.replaceState(null, "", `/?view=${view}`);
  const app = renderWithApp(<Dashboard />, queryClient.getDefaultOptions().queries);
  if (view === "agenda") await screen.findByText("Ana");
  if (view === "floor") await screen.findByRole("button", { name: /^Table 1/ });
  // Settled: the first read of the feed is done.
  await wait(100);
  return app;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // 19:10 at the venue, whatever the time zone of the machine.
  vi.setSystemTime(new Date("2026-11-27T18:10:00Z"));
  useUiStore.setState({ venueId: "v1" });
  window.localStorage.clear();
});

afterEach(() => {
  resetApiMocks();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  useServerStatus.getState().setDown(false);
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
});

describe("a booking made on another device", () => {
  it("is in the agenda within 5 seconds", async () => {
    const { book } = server();
    await open();
    book("Berta");
    await wait(5_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
  });

  it("is on the floor plan within 5 seconds", async () => {
    const { state, book } = server();
    await open("floor");
    state.occupied = true;
    book("Berta");
    await wait(5_000);
    expect(screen.getByLabelText(/Table 1 Berta/)).toBeInTheDocument();
  });

  it("is on the Service screen within 5 seconds, list and plan", async () => {
    const { state, book, reads } = server();
    await open("service");
    const plan = reads(FLOOR);
    state.occupied = true;
    book("Berta");
    await wait(5_000);
    expect(screen.getAllByText(/Berta/).length).toBeGreaterThan(0);
    expect(reads(FLOOR)).toBe(plan + 1);
  });

  it("is not missed by a read that left before it", async () => {
    const { book, reads } = server();
    await open();
    await wait(24_000);
    // The timer's read leaves just before the booking and its answer comes after the feed has told of it.
    const answered = globalThis.fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let hold = true;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const response = await answered(input, init);
      if (hold && input.startsWith(AGENDA)) {
        hold = false;
        await held;
      }
      return response;
    });
    const before = reads(AGENDA);
    await wait(6_500);
    expect(reads(AGENDA)).toBe(before + 1);
    book("Berta");
    await wait(5_000);
    expect(screen.queryByText("Berta")).not.toBeInTheDocument();
    release();
    await wait(100);
    expect(screen.getByText("Berta")).toBeInTheDocument();
    expect(reads(AGENDA)).toBe(before + 2);
  });
});

describe("what it asks for", () => {
  it("reads nothing again while nothing happens, and asks the feed 12 times a minute", async () => {
    const { reads } = server();
    await open();
    const [agenda, feed] = [reads(AGENDA), reads(EVENTS)];
    await wait(25_000);
    expect(reads(AGENDA)).toBe(agenda);
    await wait(35_000);
    expect(reads(EVENTS)).toBe(feed + 12);
    // The timer of 30 seconds goes on by itself.
    expect(reads(AGENDA)).toBeLessThanOrEqual(agenda + 2);
    expect(reads(AGENDA)).toBeGreaterThan(agenda);
  });

  it("does not read again what is rate limited by account", async () => {
    const { book, reads } = server();
    await open();
    const unclosed = reads("/v1/venues/v1/reservations/search");
    book("Berta");
    await wait(5_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
    expect(reads("/v1/venues/v1/reservations/search")).toBe(unclosed);
  });

  it("follows several pages in a row and reads the agenda once", async () => {
    const { state, book, api, reads } = server();
    await open();
    const [agenda, feed] = [reads(AGENDA), reads(EVENTS)];
    state.events.v1 += 2_500;
    book("Berta");
    await wait(5_000);
    const cursors = api.calls("GET", EVENTS).slice(feed).map((r) => new URLSearchParams(r.path.split("?")[1]).get("cursor"));
    expect(cursors).toEqual(["v1:0", "v1:1000", "v1:2000"]);
    expect(screen.getByText("Berta")).toBeInTheDocument();
    expect(reads(AGENDA)).toBe(agenda + 1);
  });

  it("goes on after a reload from where it was, not from the start of the history", async () => {
    const { state, api } = server();
    state.events.v1 = 3_000;
    const first = await open();
    first.unmount();
    const before = api.calls("GET", EVENTS).length;
    await open();
    expect(api.calls("GET", EVENTS).slice(before).map((r) => r.path)).toEqual([`${EVENTS}?limit=1000&cursor=v1%3A3000`]);
  });

  it("asks nothing on a screen without bookings of the night", async () => {
    const { reads } = server();
    await open("waitlist");
    await wait(60_000);
    expect(reads(EVENTS)).toBe(0);
  });
});

describe("a hidden tab", () => {
  it("asks nothing, and is up to date as soon as it is back", async () => {
    const { book, api } = server();
    await open();
    act(() => focusManager.setFocused(false));
    const before = api.requests.length;
    book("Berta");
    await wait(10 * 60_000);
    expect(api.requests).toHaveLength(before);

    act(() => focusManager.setFocused(true));
    await wait(100);
    expect(screen.getByText("Berta")).toBeInTheDocument();
  });

  it("stops between two pages, reads no screen, and goes on when it is back", async () => {
    const { state, api, reads } = server();
    await open();
    state.events.v1 += 5_000;
    const [agenda, feed] = [reads(AGENDA), reads(EVENTS)];
    state.feed = () => {
      focusManager.setFocused(false);
      return null;
    };
    await wait(5_000);
    expect(reads(EVENTS)).toBe(feed + 1);
    expect(reads(AGENDA)).toBe(agenda);
    const before = api.requests.length;
    await wait(60_000);
    expect(api.requests).toHaveLength(before);

    state.feed = null;
    act(() => focusManager.setFocused(true));
    await wait(100);
    expect(reads(EVENTS)).toBe(feed + 1 + 5);
  });
});

describe("another venue, another role", () => {
  it("follows the venue on screen with a cursor of its own, and leaves the other", async () => {
    const { state, api, reads, book } = server(["v1", "v2"]);
    state.events.v1 = 7;
    state.events.v2 = 3;
    await open();
    act(() => useUiStore.getState().setVenue("v2"));
    await wait(100);
    const left = reads(EVENTS);
    book("Berta", "v2");
    await wait(5_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
    expect(reads(EVENTS)).toBe(left);
    for (const { path } of api.calls("GET", "/v1/venues/v2/events")) expect(path).not.toContain("v1%3A");
  });

  it("works for a role that only reads", async () => {
    const { state, book } = server();
    state.role = "read";
    await open();
    book("Berta");
    await wait(5_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
  });

  it.each([
    ["forbidden", 403],
    ["venue_not_found", 404],
    ["unauthorized", 401],
    ["transient", 500],
  ])("goes on as before, with no message, when the feed answers %s", async (code, status) => {
    const { state, book, reads } = server();
    state.feed = () => refused(status, code);
    await open();
    const feed = reads(EVENTS);
    book("Berta");
    await wait(30_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
    for (const alert of screen.queryAllByRole("alert")) expect(alert).toBeEmptyDOMElement();
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    await wait(30_000);
    expect(reads(EVENTS) - feed).toBeLessThanOrEqual(2);
  });
});

describe("a cursor the server no longer takes", () => {
  it.each(["expired_cursor", "invalid_request"])("reads the screens again and starts over after %s", async (code) => {
    const { state, api, book, reads } = server();
    state.events.v1 = 40;
    await open();
    const [agenda, feed] = [reads(AGENDA), reads(EVENTS)];
    state.feed = (query) => (query.get("cursor") === "v1:40" ? refused(400, code) : null);
    book("Berta");
    await wait(5_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
    expect(reads(AGENDA)).toBe(agenda + 1);

    await wait(30_000);
    const paths = api.calls("GET", EVENTS).slice(feed).map((r) => r.path);
    expect(paths.slice(0, 2)).toEqual([`${EVENTS}?limit=1000&cursor=v1%3A40`, `${EVENTS}?limit=1000`]);
    book("Carlos");
    await wait(5_000);
    expect(screen.getByText("Carlos")).toBeInTheDocument();
  });

  it("does not go round when every cursor is refused", async () => {
    const { state, reads } = server();
    state.events.v1 = 40;
    await open();
    state.feed = (query) => (query.has("cursor") ? refused(400, "expired_cursor") : null);
    const [agenda, feed] = [reads(AGENDA), reads(EVENTS)];
    await wait(5 * 60_000);
    expect(reads(EVENTS) - feed).toBeLessThanOrEqual(20);
    expect(reads(AGENDA) - agenda).toBeLessThanOrEqual(30);
  });
});

describe("a server that is slow or down", () => {
  it("never has two reads of the feed on their way", async () => {
    server();
    await open();
    const answered = globalThis.fetch;
    let now = 0;
    let most = 0;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (!input.startsWith(EVENTS)) return answered(input, init);
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 12_000));
      now--;
      return answered(input, init);
    });
    await wait(60_000);
    expect(most).toBe(1);
  });

  it("asks at the pace of the timer while it is down, and is quick again after", async () => {
    const { state, book, reads } = server();
    await open();
    state.feed = () => refused(502, "error");
    await wait(5_000);
    const feed = reads(EVENTS);
    await wait(60_000);
    // Every 15 seconds, with the banner that says the server is down.
    expect(reads(EVENTS) - feed).toBeLessThanOrEqual(6);

    state.feed = null;
    await wait(30_000);
    book("Berta");
    await wait(5_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
  });
});

describe("what someone is doing", () => {
  it("keeps a half-written reservation as it is", async () => {
    const { book } = server();
    await open();
    const u = user();
    await u.click(screen.getByRole("button", { name: "New reservation" }));
    await u.type(screen.getByLabelText("Guest name"), "Dora");
    book("Berta");
    await wait(5_000);
    expect(screen.getByText("Berta")).toBeInTheDocument();
    expect(screen.getByLabelText("Guest name")).toHaveValue("Dora");
    expect(screen.getByLabelText("Guest name")).toHaveFocus();
    expect(screen.getByLabelText("Time")).toHaveValue("19:15");
  });

  it("changes nothing under a finger, and does as soon as it is up", async () => {
    const { book } = server();
    await open();
    fireEvent.pointerDown(screen.getByText("Ana"), { pointerId: 1 });
    book("Berta");
    await wait(10_000);
    expect(screen.queryByText("Berta")).not.toBeInTheDocument();
    fireEvent.pointerUp(document.body, { pointerId: 1 });
    await waitFor(() => expect(screen.getByText("Berta")).toBeInTheDocument());
  });

  it("changes nothing during a drag of the browser, which cancels the pointer when it starts", async () => {
    const { state, book } = server();
    await open("floor");
    const plan = screen.getByTestId("floor-canvas");
    fireEvent.pointerDown(plan, { pointerId: 1 });
    fireEvent.dragStart(plan);
    fireEvent.pointerCancel(plan, { pointerId: 1 });
    state.occupied = true;
    book("Berta");
    await wait(10_000);
    expect(screen.queryByLabelText(/Table 1 Berta/)).not.toBeInTheDocument();
    fireEvent.dragEnd(plan);
    await waitFor(() => expect(screen.getByLabelText(/Table 1 Berta/)).toBeInTheDocument());
  });
});
