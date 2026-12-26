import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { Reservation, Role } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";
import { AgendaView } from "./agenda-view";

// 03:00 in Madrid on the 30th: with a day change at 05:00 the night running is still the 29th.
const NOW = new Date("2026-11-30T02:00:00Z");
const SEARCH = "/v1/venues/v1/reservations/search";

function reservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: "r1",
    venueId: "v1",
    date: "2026-11-27",
    serviceDate: "2026-11-27",
    time: "20:30",
    service: "dinner",
    partySize: 2,
    status: "booked",
    version: 1,
    bookedVia: "staff",
    guest: { name: "Jane Doe", contact: "jane@example.com", consent: "unknown" },
    ...overrides,
  };
}

/** A fake engine that holds the reservations, applies the allowed transitions and answers like the API. */
function setup(
  initial: Reservation[],
  { role = "write" as Role, fail = (_to: string): MockResponse | undefined => undefined } = {},
) {
  const stored = new Map(initial.map((r) => [r.id, r]));
  const from: Record<string, string> = { seated: "booked", attended: "seated", no_show: "booked" };
  const perReservation = Object.fromEntries(
    initial.flatMap(({ id }) => [
      [`GET /v1/venues/v1/reservations/${id}`, () => ({ body: stored.get(id) })],
      [
        `POST /v1/venues/v1/reservations/${id}/status`,
        (req: { body: unknown }) => {
          const to = (req.body as { status: string }).status;
          const failed = fail(to);
          if (failed) return failed;
          const current = stored.get(id)!;
          if (current.status !== from[to]) return { status: 409, body: { code: "invalid_transition" } };
          const saved = { ...current, status: to, version: current.version + 1, undoTo: from[to] as "booked" | "seated" };
          stored.set(id, saved);
          return { body: saved };
        },
      ],
      [
        `POST /v1/venues/v1/reservations/${id}/status/undo`,
        () => {
          const current = stored.get(id)!;
          const saved = { ...current, status: from[current.status], version: current.version + 1, undoTo: null };
          stored.set(id, saved);
          return { body: saved };
        },
      ],
    ]),
  );
  const api = mockApi({
    "GET /v1/venues": { body: { venues: [{ id: "v1", name: "Venue", timezone: "Europe/Madrid", enabled: true, role }] } },
    "GET /v1/venues/v1/config": { body: { dayChangeTime: "05:00" } },
    "GET /v1/venues/v1/agenda": { body: { reservations: [] } },
    "GET /v1/venues/v1/tables": { body: { tables: [] } },
    [`GET ${SEARCH}`]: () => ({
      body: { reservations: [...stored.values()].filter((r) => ["booked", "seated"].includes(r.status)) },
    }),
    ...perReservation,
  });
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role }}>
      <AgendaView venueId="v1" />
    </NavigationProvider>,
  );
  const writes = () => api.writes().map((w) => `${w.path.split("/").at(-2)} ${(w.body as { status: string }).status}`);
  return { api, stored, writes, user: userEvent.setup() };
}

async function openReview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Review" }));
  return screen.getByRole("dialog");
}

const row = (name: string) => screen.getByText(name, { selector: "[data-guest]" }).closest("li") as HTMLElement;
const press = (user: ReturnType<typeof userEvent.setup>, guest: string, label: string) =>
  user.click(within(row(guest)).getByRole("button", { name: label }));

describe("reservations of earlier nights that are still open", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    window.history.replaceState(null, "", "/?date=2026-12-10");
  });
  afterEach(() => {
    vi.useRealTimers();
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
    window.history.replaceState(null, "", "/");
  });

  it("counts a past booked reservation whatever day is selected, over the 30 nights before the one running", async () => {
    const { api } = setup([reservation()]);

    expect(await screen.findByText("1 reservation from the last 30 nights is still open.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const query = new URL(api.calls("GET", SEARCH)[0].path, "http://x").searchParams;
    expect(query.get("nightStart")).toBe("2026-10-30");
    expect(query.get("nightEnd")).toBe("2026-11-29");
    expect(query.getAll("status")).toEqual(["booked", "seated"]);
  });

  it("shows nothing when no reservation is open", async () => {
    const { api } = setup([]);

    await waitFor(() => expect(api.calls("GET", SEARCH)).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Review" })).not.toBeInTheDocument();
  });

  it("neither asks nor shows it to a role that cannot change a status", async () => {
    const { api } = setup([reservation()], { role: "read" });

    await screen.findByText("No reservations");
    expect(screen.queryByRole("button", { name: "Review" })).not.toBeInTheDocument();
    expect(api.calls("GET", SEARCH)).toHaveLength(0);
  });

  it("groups by night, newest first, and never shows allergies or contact", async () => {
    const { user } = setup([
      reservation({ guest: { name: "Older Guest", contact: "older@example.com" } }),
      reservation({
        id: "r2",
        date: "2026-11-29",
        serviceDate: "2026-11-28",
        time: "00:30",
        status: "seated",
        partySize: 4,
        guest: { name: "Late Guest" },
        dietary: { allergens: ["peanuts"], diets: [], note: "very allergic", consented: true, consentVersion: null, recordedAt: "", recordedBy: "" },
      }),
    ]);
    const dialog = await openReview(user);

    expect(within(dialog).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Saturday, November 28",
      "Friday, November 27",
    ]);
    expect(row("Late Guest")).toHaveTextContent("00:30");
    expect(row("Late Guest")).toHaveTextContent("Sunday, November 29");
    expect(row("Late Guest")).toHaveTextContent("Party of 4");
    expect(row("Late Guest")).toHaveTextContent("Seated");
    expect(within(row("Late Guest")).queryByRole("button", { name: "No-show" })).not.toBeInTheDocument();
    expect(within(row("Older Guest")).getByRole("button", { name: "No-show" })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/allerg|peanut|older@example/i);
  });

  it("marks a booked one attended by seating it first, moves the focus on, and says when none is left", async () => {
    const { user, writes } = setup([reservation(), reservation({ id: "r2", time: "21:00", guest: { name: "John Roe" } })]);
    await openReview(user);

    await press(user, "Jane Doe", "Attended");
    await waitFor(() => expect(screen.queryByText("Jane Doe")).not.toBeInTheDocument());
    expect(writes()).toEqual(["r1 seated", "r1 attended"]);
    expect(row("John Roe")).toHaveFocus();

    await press(user, "John Roe", "No-show");
    const done = await screen.findByText("No reservations left to close.");
    expect(writes()).toEqual(["r1 seated", "r1 attended", "r2 no_show"]);
    expect(done).toHaveFocus();
    expect(screen.queryByText("Review")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByLabelText("Date")).toHaveFocus());
  });

  it("marks a seated one attended with one write", async () => {
    const { user, writes } = setup([reservation({ status: "seated" })]);
    await openReview(user);

    await press(user, "Jane Doe", "Attended");
    await screen.findByText("No reservations left to close.");
    expect(writes()).toEqual(["r1 attended"]);
  });

  it("sends once when the button is pressed twice", async () => {
    const { user, writes } = setup([reservation()]);
    await openReview(user);

    await user.dblClick(within(row("Jane Doe")).getByRole("button", { name: "Attended" }));
    await screen.findByText("No reservations left to close.");
    expect(writes()).toEqual(["r1 seated", "r1 attended"]);
  });

  it("keeps the row with its real status when the second write fails, and retries only that write", async () => {
    let broken = true;
    const { user, writes } = setup([reservation()], {
      fail: (to) => (to === "attended" && broken ? { status: 503, body: { code: "venue_busy" } } : undefined),
    });
    await openReview(user);

    await press(user, "Jane Doe", "Attended");
    expect(await within(row("Jane Doe")).findByRole("alert")).toBeInTheDocument();
    expect(row("Jane Doe")).toHaveTextContent("Seated");
    expect(within(row("Jane Doe")).queryByRole("button", { name: "No-show" })).not.toBeInTheDocument();

    broken = false;
    await press(user, "Jane Doe", "Attended");
    await screen.findByText("No reservations left to close.");
    expect(writes()).toEqual(["r1 seated", "r1 attended", "r1 attended"]);
  });

  it("asks nothing for a no-show, and a row brought back by Undo can be closed again", async () => {
    const { user, writes } = setup([reservation()]);
    await openReview(user);

    await press(user, "Jane Doe", "No-show");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await screen.findByText("No reservations left to close.");
    // The rule that lets a message take its taps beside an open dialog is in index.css, which jsdom does not load.
    await userEvent.setup({ pointerEventsCheck: 0 }).click(await screen.findByRole("button", { name: "Undo" }));

    expect(await screen.findByText("Undone: it is booked again.")).toBeInTheDocument();
    await waitFor(() => expect(row("Jane Doe")).toHaveTextContent("Booked"));
    await press(user, "Jane Doe", "Attended");
    await screen.findByText("No reservations left to close.");
    expect(writes().at(-1)).toBe("r1 attended");
  });

  it("undoes two rows one after the other", async () => {
    const { user, writes } = setup([reservation(), reservation({ id: "r2", time: "21:00", guest: { name: "John Roe" } })]);
    await openReview(user);
    for (const name of ["Jane Doe", "John Roe"]) {
      await press(user, name, "No-show");
      await userEvent.setup({ pointerEventsCheck: 0 }).click(await screen.findByRole("button", { name: "Undo" }));
      await waitFor(() => expect(row(name)).toHaveTextContent("Booked"));
    }
    expect(writes().filter((w) => w.startsWith("status"))).toHaveLength(2);
  });

  it("offers Undo for an attended one that was seated, and says where to undo one that was booked", async () => {
    const { user } = setup([
      reservation({ status: "seated" }),
      reservation({ id: "r2", time: "21:00", guest: { name: "John Roe" } }),
    ]);
    await openReview(user);

    await press(user, "John Roe", "Attended");
    await screen.findByText("Status changed to Attended");
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    expect(screen.getByText("Undo it in that day's Agenda, in the reservation's menu.")).toBeInTheDocument();

    await press(user, "Jane Doe", "Attended");
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(undo.closest("[data-sonner-toast]")).not.toHaveTextContent("Undo it in that day's Agenda");
  });

  it("reads again when someone else changed the reservation, and says so", async () => {
    const { user, stored } = setup([reservation()]);
    await openReview(user);
    stored.set("r1", reservation({ status: "seated", version: 2 }));

    await press(user, "Jane Doe", "No-show");
    expect(await within(row("Jane Doe")).findByRole("alert")).toHaveTextContent("changed in the meantime");
    expect(row("Jane Doe")).toHaveTextContent("Seated");
  });

  it("drops a row someone else already closed and says what it is now", async () => {
    const { user, stored } = setup([reservation()]);
    await openReview(user);
    stored.set("r1", reservation({ status: "cancelled", version: 2 }));

    await press(user, "Jane Doe", "Attended");
    await screen.findByText("No reservations left to close.");
    expect(await screen.findByText("That reservation had already changed. It is now: Cancelled.")).toBeInTheDocument();
  });

  it("sends staff to the day when the reservation needs a table first", async () => {
    const { user } = setup([reservation()], { fail: () => ({ status: 409, body: { code: "table_required" } }) });
    await openReview(user);

    await press(user, "Jane Doe", "Attended");
    expect(await within(row("Jane Doe")).findByRole("alert")).toHaveTextContent("no table");
    await press(user, "Jane Doe", "Go to that day");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Date")).toHaveValue("2026-11-27");
    expect(screen.getByLabelText("Date")).toHaveFocus();
  });

  it("sends staff to the night of a booking after midnight, not to its calendar date", async () => {
    const { user } = setup([reservation({ date: "2026-11-28", time: "00:30" })], {
      fail: () => ({ status: 409, body: { code: "table_required" } }),
    });
    await openReview(user);

    await press(user, "Jane Doe", "Attended");
    await user.click(await within(row("Jane Doe")).findByRole("button", { name: "Go to that day" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Date")).toHaveValue("2026-11-27");
  });

  it("opens on the first row, so a second Enter from the keyboard marks nobody", async () => {
    const { user, writes } = setup([reservation(), reservation({ id: "r2", time: "21:00", guest: { name: "John Roe" } })]);
    (await screen.findByRole("button", { name: "Review" })).focus();

    await user.keyboard("{Enter}");
    await screen.findByRole("dialog");
    expect(row("Jane Doe")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(writes()).toEqual([]);

    await user.tab();
    expect(within(row("Jane Doe")).getByRole("button", { name: "Attended" })).toHaveFocus();
  });

  it("says it in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    const { user } = setup([reservation(), reservation({ id: "r2", guest: { name: "John Roe" } })]);

    expect(await screen.findByText("2 reservas de las últimas 30 noches siguen sin cerrar.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Revisar" }));
    expect(screen.getByRole("dialog", { name: "Reservas sin cerrar" })).toBeInTheDocument();
    expect(within(row("Jane Doe")).getByRole("button", { name: "Asistió" })).toBeInTheDocument();
    expect(within(row("Jane Doe")).getByRole("button", { name: "No se presentó" })).toBeInTheDocument();
  });
});
