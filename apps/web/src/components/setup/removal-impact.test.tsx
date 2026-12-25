import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/stores/ui-store";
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
    "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
    "GET /v1/venues/v1/services": { body: { services: SERVICES } },
    "DELETE /v1/venues/v1/tables/t1": { body: { tables: [TABLES[1]] } },
    "DELETE /v1/venues/v1/services/dinner": { body: { services: [] } },
    [`GET ${SEARCH}`]: search(all),
    ...routes,
  });

async function ask(name: string) {
  const user = userEvent.setup();
  renderWithApp(<SetupView venueId="v1" role="admin" />);
  await user.click(await screen.findByRole("button", { name }));
  return { user, dialog: within(await screen.findByRole("dialog")) };
}

describe("What removing a table or a service does to its bookings", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
    window.history.replaceState(null, "", "/?section=room");
  });
  afterEach(() => {
    vi.useRealTimers();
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
    expect(dialog.queryByText(/other tables/)).not.toBeInTheDocument();
    expect(dialog.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Dec 25, 2026 · 13:00 · 2 guests",
      "Dec 26, 2026 · 21:00 · 1 guest",
      "Dec 27, 2026 · 21:00 · 2 guests",
      "Mar 28, 2027 · 21:00 · 2 guests",
      "Mar 29, 2027 · 21:00 · 2 guests",
    ]);
    expect(dialog.getByText("and 2 more")).toBeInTheDocument();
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

  it("tells the bookings that keep another table from those left without one", async () => {
    setup([booking("2026-12-26", { tables: ["t1", "t2"] }), booking("2026-12-27", { tables: ["t2", "t1"] }), booking("2026-12-28")]);
    const { dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("3 active bookings use this table.")).toBeInTheDocument();
    expect(dialog.getByText("1 is left without a table until you assign another.")).toBeInTheDocument();
    expect(dialog.getByText("2 keep their other tables.")).toBeInTheDocument();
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

  it("does not know the number while the venue's day is a guess", async () => {
    const api = setup([booking("2026-12-26")], { "GET /v1/venues/v1/config": { status: 500, body: { code: "transient" } } });
    const { dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText(/could not be counted/)).toBeInTheDocument();
    expect(api.calls("GET", SEARCH)).toHaveLength(0);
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

  it("counts again each time it opens", async () => {
    const all = [booking("2026-12-26")];
    setup(all);
    const { user, dialog } = await ask("Remove Mesa 1");
    expect(await dialog.findByText("1 active booking uses this table.")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    all.push(booking("2026-12-27"));
    await user.keyboard("{Enter}");
    const again = within(await screen.findByRole("dialog"));
    expect(await again.findByText("2 active bookings use this table.")).toBeInTheDocument();
    expect(again.queryByText("1 active booking uses this table.")).not.toBeInTheDocument();
  });

  it("says it in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    setup([booking("2026-12-26"), booking("2026-12-27", { tables: ["t1", "t2"] })]);
    const { dialog } = await ask("Quitar Mesa 1");
    expect(await dialog.findByText("2 reservas activas usan esta mesa.")).toBeInTheDocument();
    expect(dialog.getByText("1 se queda sin mesa hasta que le asignes otra.")).toBeInTheDocument();
    expect(dialog.getByText("1 conserva sus otras mesas.")).toBeInTheDocument();
    expect(dialog.getByText("Comprobado desde hoy hasta el 20 sept 2029, no más allá.")).toBeInTheDocument();
  });
});
