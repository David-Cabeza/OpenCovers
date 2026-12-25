import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/stores/ui-store";
import { rememberReservation } from "@/lib/reservation-cache";
import type { Reservation } from "@/lib/api";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";
import { SetupView } from "./setup-view";

const SEARCH = "/v1/venues/v1/reservations/search";
const table = (id: string, name: string) => ({ id, name, seats: 4, zone: "", shape: "round", posX: 0, posY: 0, rotation: 0 });
const TABLES = [table("t1", "Mesa 1"), table("t2", "Mesa 2")];
const SERVICES = [{ name: "dinner", openStart: "20:00", openEnd: "23:00", days: [1, 2, 3, 4, 5, 6, 7] }];

let nextId = 0;
const booking = (date: string, over: Record<string, unknown> = {}) => ({
  id: `r${++nextId}`, venueId: "v1", date, serviceDate: date, time: "21:00", service: "dinner", partySize: 2,
  status: "booked", version: 1, bookedVia: "", guest: {}, tables: ["t1"], ...over,
});
type Booking = ReturnType<typeof booking>;

/** Answers a search as the API does: the nights and the statuses asked for, and nothing over 93 nights. */
const search = (all: Booking[]) => (req: RecordedRequest) => {
  const query = new URL(req.path, "http://x").searchParams;
  const start = query.get("nightStart") as string;
  const end = query.get("nightEnd") as string;
  if ((Date.parse(end) - Date.parse(start)) / 86_400_000 > 93) return { status: 400, body: { code: "invalid_request" } };
  const statuses = query.getAll("status");
  const reservations = all.filter((r) => r.serviceDate >= start && r.serviceDate < end && statuses.includes(r.status));
  return { body: { reservations } };
};

const setup = (all: Booking[], routes: Parameters<typeof mockApi>[0] = {}) =>
  mockApi({
    "GET /v1/venues": { body: { venues: [{ id: "v1", name: "Faro", timezone: "Europe/Madrid", enabled: true, role: "admin" }] } },
    "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
    "GET /v1/venues/v1/services": { body: { services: SERVICES } },
    "DELETE /v1/venues/v1/tables/t1": { body: { tables: [TABLES[1]] } },
    "DELETE /v1/venues/v1/services/dinner": { body: { services: [] } },
    [`GET ${SEARCH}`]: search(all),
    ...routes,
  });

async function ask(name: string) {
  const user = userEvent.setup();
  const { queryClient } = renderWithApp(<SetupView venueId="v1" role="admin" />);
  await user.click(await screen.findByRole("button", { name }));
  return { user, queryClient, dialog: within(await screen.findByRole("dialog")) };
}

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** Leaves the tab and comes back to it. */
const comeBack = () => act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });

describe("What removing a table or a service does to its bookings", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
    window.history.replaceState(null, "", "/?section=room");
  });
  afterEach(() => {
    vi.useRealTimers();
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    useUiStore.setState({ locale: "en" });
    window.history.replaceState(null, "", "/");
    resetApiMocks();
  });

  it("counts every active booking of the table, near and far, and lists the next ones", async () => {
    const api = setup([
      booking("2026-12-25", { status: "seated", time: "13:00" }),
      booking("2026-12-26", { partySize: 1 }),
      ...["2026-12-27", "2027-03-28", "2027-03-29", "2028-02-29"].map((d) => booking(d)),
      // The last night counted, in the last read.
      booking("2029-09-20"),
      booking("2026-12-26", { tables: ["t2"] }),
    ]);
    const { user, dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("7 active bookings use this table.")).toBeInTheDocument();
    expect(dialog.getByText("7 are left without a table until you assign another.")).toBeInTheDocument();
    expect(dialog.queryByText(/another table/)).not.toBeInTheDocument();
    expect(dialog.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Dec 25, 2026 · 13:00 · 2 guests",
      "Dec 26, 2026 · 21:00 · 1 guest",
      "Dec 27, 2026 · 21:00 · 2 guests",
      "Mar 28, 2027 · 21:00 · 2 guests",
      "Mar 29, 2027 · 21:00 · 2 guests",
    ]);
    expect(dialog.getByText("and 2 more")).toBeInTheDocument();
    expect(dialog.getByText(/this cannot be undone/)).toBeInTheDocument();
    expect(dialog.getByText("Checked from today to Sep 20, 2029, not beyond.")).toBeInTheDocument();
    expect(api.calls("DELETE", "/v1/venues/v1/tables/t1")).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Remove table" }));
    await waitFor(() => expect(api.calls("DELETE", "/v1/venues/v1/tables/t1")).toHaveLength(1));
  });

  it("does not count cancelled, finished or past bookings, and says there are none", async () => {
    const api = setup([
      booking("2026-12-26", { status: "cancelled" }),
      booking("2026-12-25", { status: "attended" }),
      booking("2026-12-25", { status: "no_show" }),
      booking("2026-12-24"),
    ]);
    const { user, dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("No active booking uses this table.")).toBeInTheDocument();
    expect(dialog.queryByRole("listitem")).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Remove table" }));
    await waitFor(() => expect(api.calls("DELETE", "/v1/venues/v1/tables/t1")).toHaveLength(1));
  });

  it("tells the bookings left without a table, on too few seats, and well seated on another", async () => {
    setup([
      booking("2026-12-26", { tables: ["t1", "t2"], partySize: 8 }),
      booking("2026-12-27", { tables: ["t2", "t1"], partySize: 4 }),
      booking("2026-12-28", { tables: ["t2", "t1"], partySize: 3 }),
      booking("2026-12-29", { partySize: 4 }),
    ]);
    const { dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("4 active bookings use this table.")).toBeInTheDocument();
    expect(dialog.getByText("1 is left without a table until you assign another.")).toBeInTheDocument();
    expect(dialog.getByText("1 keeps another table, but is seats short.")).toBeInTheDocument();
    expect(dialog.getByText("2 keep another table.")).toBeInTheDocument();
    // The words the agenda marks it with afterwards.
    expect(dialog.getAllByRole("listitem").map((li) => li.textContent?.includes("4 seats short"))).toEqual([true, false, false, false]);
  });

  it("does not say a booking keeps the table that was removed a moment before", async () => {
    const joined = booking("2026-12-26", { tables: ["t1", "t2"], partySize: 8 });
    let tables = TABLES;
    setup([joined], {
      "GET /v1/venues/v1/tables": () => ({ body: { tables } }),
      "DELETE /v1/venues/v1/tables/t2": () => {
        tables = [TABLES[0]];
        joined.tables = ["t1"];
        return { body: { tables } };
      },
    });
    const first = await ask("Remove Mesa 2");
    await first.dialog.findByText("1 keeps another table, but is seats short.");
    await first.user.click(first.dialog.getByRole("button", { name: "Remove table" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await first.user.click(await screen.findByRole("button", { name: "Remove Mesa 1" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText("1 is left without a table until you assign another.")).toBeInTheDocument();
    expect(dialog.queryByText(/another table/)).not.toBeInTheDocument();
  });

  it("counts once a booking that comes in two reads because it was moved between them", async () => {
    const moved = booking("2026-12-26");
    const all = [moved];
    setup(all, {
      [`GET ${SEARCH}`]: (req) => {
        const answer = search(all)(req);
        if (req.path.includes("nightStart=2026-12-25")) all.push({ ...moved, date: "2029-09-20", serviceDate: "2029-09-20", version: 2 });
        return answer;
      },
    });
    const { dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
  });

  it("counts a service by its name and says its bookings stay", async () => {
    setup([booking("2026-12-26"), booking("2026-12-26", { service: "lunch" })]);
    const { dialog } = await ask("Remove dinner");
    expect(await dialog.findByText("1 active booking is for this service.")).toBeInTheDocument();
    expect(dialog.getByText("They stay in the agenda, with their time and tables. None is cancelled.")).toBeInTheDocument();
    expect(dialog.getAllByRole("listitem")).toHaveLength(1);
  });

  it("gives no number when a single read fails, still removes, and counts again when asked", async () => {
    const all = [booking("2026-12-26")];
    let failing = true;
    const api = setup(all, {
      [`GET ${SEARCH}`]: (req) =>
        failing && req.path.includes("nightEnd=2029-09-21") ? { status: 429, body: { code: "rate_limited" } } : search(all)(req),
    });
    const { user, dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText(/could not be counted, so we do not know how many/)).toBeInTheDocument();
    expect(dialog.queryByText(/active booking/)).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Remove table" })).toBeEnabled();
    failing = false;
    await user.click(dialog.getByRole("button", { name: "Count again" }));
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
    expect(api.writes()).toHaveLength(0);
  });

  it("does not know the number while the venue's day is a guess, and reads the day again when asked", async () => {
    let config: { status?: number; body: unknown } = { status: 500, body: { code: "transient" } };
    const api = setup([booking("2026-12-26")], { "GET /v1/venues/v1/config": () => config });
    const { user, dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText(/could not be counted/)).toBeInTheDocument();
    expect(api.calls("GET", SEARCH)).toHaveLength(0);
    config = { body: { dayChangeTime: "00:00" } };
    await user.click(dialog.getByRole("button", { name: "Count again" }));
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
  });

  it("opens while it counts, asks a few reads at a time and stops when the dialog closes", async () => {
    const api = setup([booking("2026-12-26")]);
    const answer = globalThis.fetch;
    const waiting: (() => void)[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(SEARCH)) await new Promise<void>((go) => waiting.push(go));
      return answer(input, init);
    });
    const { user, dialog } = await ask("Remove Mesa 1");
    expect(dialog.getByText("Counting the bookings that use this table. We do not know yet how many there are.")).toBeInTheDocument();
    expect(dialog.queryByText(/active booking/)).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Remove table" })).toBeEnabled();
    await waitFor(() => expect(waiting).toHaveLength(3));
    await user.click(dialog.getByRole("button", { name: "Keep table" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    for (const go of waiting) go();
    await waitFor(() => expect(api.calls("GET", SEARCH)).toHaveLength(3));
    await new Promise((done) => setTimeout(done, 20));
    expect(waiting).toHaveLength(3);
    expect(api.writes()).toHaveLength(0);
  });

  it("uses a count again for a few seconds, for any table, and then counts again", async () => {
    const all = [booking("2026-12-26"), booking("2026-12-26", { tables: ["t2"] })];
    const api = setup(all);
    const { user, dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
    const reads = api.calls("GET", SEARCH).length;
    const reopen = async (name: string) => {
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await user.click(screen.getByRole("button", { name }));
      return within(await screen.findByRole("dialog"));
    };
    expect((await reopen("Remove Mesa 2")).getByText("1 active booking uses this table.")).toBeInTheDocument();
    expect(api.calls("GET", SEARCH)).toHaveLength(reads);
    all.push(booking("2026-12-27"));
    later(16_000);
    const again = await reopen("Remove Mesa 1");
    expect(again.queryByText("1 active booking uses this table.")).not.toBeInTheDocument();
    expect(await again.findByText("2 active bookings use this table.")).toBeInTheDocument();
  });

  it("leaves out a booking this app has just seen cancelled", async () => {
    const gone = booking("2026-12-26");
    setup([gone, booking("2026-12-27")]);
    const { dialog, queryClient } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("2 active bookings use this table.")).toBeInTheDocument();
    act(() => rememberReservation(queryClient, "v1", { ...gone, status: "cancelled", version: 2 } as Reservation));
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
  });

  it("counts again when the tablet comes back to the screen", async () => {
    const all = [booking("2026-12-26")];
    setup(all);
    const { dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
    all.push(booking("2026-12-27"));
    later(16_000);
    comeBack();
    expect(await dialog.findByText("2 active bookings use this table.")).toBeInTheDocument();
  });

  it("stops giving the number it had when it cannot count again without a connection", async () => {
    setup([booking("2026-12-26")]);
    const { dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
    later(16_000);
    act(() => onlineManager.setOnline(false));
    comeBack();
    expect(await dialog.findByText(/could not be counted/)).toBeInTheDocument();
    expect(dialog.queryByText(/active booking/)).not.toBeInTheDocument();
  });

  it("says it in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    setup([booking("2026-12-26"), booking("2026-12-27", { tables: ["t1", "t2"] })]);
    const { dialog } = await ask("Quitar Mesa 1");
    expect(await dialog.findByText("2 reservas activas usan esta mesa.")).toBeInTheDocument();
    expect(dialog.getByText("1 se queda sin mesa hasta que le asignes otra.")).toBeInTheDocument();
    expect(dialog.getByText("1 conserva otra mesa.")).toBeInTheDocument();
    expect(dialog.getByText("Comprobado desde hoy hasta el 20 sept 2029, no más allá.")).toBeInTheDocument();
  });
});
