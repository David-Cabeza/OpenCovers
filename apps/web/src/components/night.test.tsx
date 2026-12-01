import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgendaView } from "@/components/agenda/agenda-view";
import { AvailabilityView } from "@/components/availability/availability-view";
import { FloorView } from "@/components/floor/floor-view";
import { PacingView } from "@/components/pacing/pacing-view";
import { PreShiftView } from "@/components/preshift/pre-shift-view";
import type { Reservation } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";

// ADR-0031: the host sees one night on one screen, past midnight included.

const FRI = "2026-12-25";
const SAT = "2026-12-26";
const SUN = "2026-12-27";
// Fourteen hours ahead of UTC, so nothing here can pass on the clock of whoever runs the tests.
const ZONE = "Pacific/Kiritimati";
const at = (date: string, time: string) => new Date(`${date}T${time}:00+14:00`);

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const DINNER = { name: "dinner", openStart: "19:00", openEnd: "01:00", days: EVERY_DAY };
const LATE = { name: "late", openStart: "00:00", openEnd: "03:00", days: EVERY_DAY };
const LUNCH = { name: "lunch", openStart: "13:00", openEnd: "16:00", days: EVERY_DAY };

const TABLES = [
  { id: "t1", name: "Table 1", seats: 4, zone: "", shape: "rect", posX: 0, posY: 0, rotation: 0 },
  { id: "t2", name: "Table 2", seats: 4, zone: "", shape: "rect", posX: 0, posY: 0, rotation: 0 },
];

function booking(id: string, date: string, time: string, extra: Partial<Reservation> = {}): Reservation {
  return {
    id,
    venueId: "v1",
    date,
    serviceDate: time < "05:00" ? previous(date) : date,
    time,
    service: "dinner",
    partySize: 2,
    status: "booked",
    version: 1,
    bookedVia: "staff",
    guest: { name: id },
    tables: ["t1"],
    ...extra,
  };
}

const previous = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const query = (req: RecordedRequest) => new URLSearchParams(req.path.split("?")[1]);

function setup(
  view: ReactElement,
  {
    services = [DINNER],
    nights = {},
    dayChangeTime = "05:00",
    routes = {},
  }: {
    services?: (typeof DINNER)[];
    nights?: Record<string, Reservation[]>;
    dayChangeTime?: string;
    routes?: Parameters<typeof mockApi>[0];
  } = {},
) {
  const api = mockApi({
    "GET /v1/venues": { body: { venues: [{ id: "v1", name: "Venue", timezone: ZONE, enabled: true, role: "write" }] } },
    "GET /v1/venues/v1/config": { body: { dayChangeTime } },
    "GET /v1/venues/v1/services": { body: { services } },
    "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
    "GET /v1/venues/v1/agenda": (req) => ({ body: { reservations: nights[query(req).get("night")!] ?? [] } }),
    "GET /v1/venues/v1/reservations/search": { body: { reservations: [] } },
    "GET /v1/venues/v1/waitlist": { body: { entries: [] } },
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    "POST /v1/venues/v1/reservations": { body: { id: "r9", tables: [] } },
    ...routes,
  });
  renderWithApp(view);
  const asked = (path: string) => api.calls("GET", `/v1/venues/v1/${path}`).map((r) => Object.fromEntries(query(r)));
  return { api, asked, user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }) };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // 00:30 on Saturday at the venue, so Friday's night is still running.
  vi.setSystemTime(at(SAT, "00:30"));
});

afterEach(() => {
  resetApiMocks();
  useUiStore.setState({ locale: "en" });
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
});

async function newReservation({ user }: ReturnType<typeof setup>) {
  await user.click(await screen.findByRole("button", { name: "New reservation" }));
  return screen.findByRole("dialog", { name: "New reservation" });
}

async function create({ api, user }: ReturnType<typeof setup>, dialog: HTMLElement) {
  await user.click(within(dialog).getByRole("button", { name: "Create reservation" }));
  await waitFor(() => expect(api.writes()).toHaveLength(1));
  return api.writes()[0].body;
}

const typeTime = (dialog: HTMLElement, value: string) =>
  fireEvent.change(within(dialog).getByLabelText("Time"), { target: { value } });

describe("the agenda after midnight", () => {
  it("is still on the night running, and asks for it as a night", async () => {
    const s = setup(<AgendaView venueId="v1" />, { nights: { [FRI]: [booking("Ana", SAT, "00:30")] } });

    expect(await screen.findByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("Night of Friday, December 25")).toBeInTheDocument();
    expect(screen.getByLabelText("Date")).toHaveValue(FRI);
    expect(screen.queryByRole("button", { name: "Today" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New reservation" })).toBeEnabled();
    expect(s.asked("agenda").every((q) => q.night === FRI && q.date === undefined)).toBe(true);
  });

  it("marks a time after midnight, and says which day it is", async () => {
    setup(<AgendaView venueId="v1" />, {
      nights: { [FRI]: [booking("Eva", FRI, "23:30"), booking("Ana", SAT, "00:30")] },
    });

    const row = (await screen.findByText("Ana")).closest("[data-slot=reservation-row]") as HTMLElement;
    expect(within(row).getByText("+1")).toBeInTheDocument();
    expect(row).toHaveTextContent("00:30+1, next day");
    const before = screen.getByText("Eva").closest("[data-slot=reservation-row]") as HTMLElement;
    expect(within(before).queryByText("+1")).not.toBeInTheDocument();
    expect(screen.getByText("+1: after midnight, on Saturday, December 26")).toBeInTheDocument();
  });

  it("counts the night before as past, and Today brings back the night running", async () => {
    window.history.replaceState(null, "", "/?date=2026-12-24");
    const { user } = setup(<AgendaView venueId="v1" />);

    expect(await screen.findByRole("button", { name: "New reservation" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Today" }));

    expect(screen.getByLabelText("Date")).toHaveValue(FRI);
    expect(window.location.search).toBe("");
  });

  it("moves on to the next night at the day change, on a screen left open", async () => {
    vi.setSystemTime(at(SAT, "04:59"));
    const s = setup(<AgendaView venueId="v1" />);
    expect(await screen.findByText("Night of Friday, December 25")).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(75_000));

    expect(await screen.findByText("Night of Saturday, December 26")).toBeInTheDocument();
    expect(s.asked("agenda").at(-1)).toEqual({ night: SAT });
  });

  it("reads as a plain day where no service runs past midnight", async () => {
    vi.setSystemTime(at(FRI, "14:00"));
    setup(<AgendaView venueId="v1" />, {
      services: [LUNCH],
      nights: { [FRI]: [booking("Ana", FRI, "14:00", { service: "lunch" })] },
    });

    expect(await screen.findByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("Friday, December 25")).toBeInTheDocument();
    expect(screen.queryByText(/Night of/)).not.toBeInTheDocument();
    expect(screen.queryByText("+1")).not.toBeInTheDocument();
  });

  it("says the night in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    setup(<AgendaView venueId="v1" />);
    expect(await screen.findByText("Noche del viernes, 25 de diciembre")).toBeInTheDocument();
  });
});

describe("a new reservation from the agenda", () => {
  it("offers the next quarter hour of the night running, on its calendar date", async () => {
    const s = setup(<AgendaView venueId="v1" />);
    const dialog = await newReservation(s);

    expect(within(dialog).getByLabelText("Time")).toHaveValue("00:45");
    expect(await create(s, dialog)).toMatchObject({ date: SAT, time: "00:45" });
  });

  it("books a typed 00:30 on the day after the night on screen, and says so", async () => {
    window.history.replaceState(null, "", "/?date=2027-01-08");
    const s = setup(<AgendaView venueId="v1" />);
    const dialog = await newReservation(s);
    typeTime(dialog, "00:30");

    expect(dialog).toHaveAccessibleDescription(
      "Saturday, January 9 at 00:30, after midnight on the night of Friday, January 8",
    );
    expect(await create(s, dialog)).toMatchObject({ date: "2027-01-09", time: "00:30" });
  });

  it("books a typed 23:30 on the night's own date", async () => {
    window.history.replaceState(null, "", "/?date=2027-01-08");
    const s = setup(<AgendaView venueId="v1" />);
    const dialog = await newReservation(s);
    typeTime(dialog, "23:30");

    expect(await create(s, dialog)).toMatchObject({ date: "2027-01-08", time: "23:30" });
  });

  it("keeps the typed date as written when the day changes at 00:00", async () => {
    window.history.replaceState(null, "", "/?date=2027-01-08");
    const s = setup(<AgendaView venueId="v1" />, { dayChangeTime: "00:00" });
    const dialog = await newReservation(s);
    typeTime(dialog, "00:30");

    expect(await create(s, dialog)).toMatchObject({ date: "2027-01-08", time: "00:30" });
  });

  it("keeps the night it was opened on when the day changes behind it", async () => {
    vi.setSystemTime(at(SAT, "04:59"));
    const s = setup(<AgendaView venueId="v1" />);
    const dialog = await newReservation(s);
    expect(within(dialog).getByLabelText("Time")).toHaveValue("04:45");

    await act(() => vi.advanceTimersByTimeAsync(75_000));

    expect(await create(s, dialog)).toMatchObject({ date: SAT, time: "04:45" });
  });

  it("shows busy a table held from before midnight", async () => {
    const s = setup(<AgendaView venueId="v1" />, { nights: { [FRI]: [booking("Eva", FRI, "23:30")] } });
    const dialog = await newReservation(s);
    typeTime(dialog, "00:30");
    await s.user.click(within(dialog).getByRole("radio", { name: "Choose table" }));

    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: /Table 1/ })).toHaveAttribute("aria-disabled", "true"),
    );
    expect(within(dialog).getByRole("button", { name: /Table 2/ })).not.toHaveAttribute("aria-disabled");

    // Two hours and more later it is free again.
    typeTime(dialog, "01:30");
    expect(within(dialog).getByRole("button", { name: /Table 1/ })).not.toHaveAttribute("aria-disabled");
  });

  it("shows busy a table held across the day change", async () => {
    window.history.replaceState(null, "", `/?date=${SAT}`);
    const s = setup(<AgendaView venueId="v1" />, { nights: { [FRI]: [booking("Eva", SAT, "04:00")] } });
    const dialog = await newReservation(s);
    typeTime(dialog, "05:30");
    await s.user.click(within(dialog).getByRole("radio", { name: "Choose table" }));

    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: /Table 1/ })).toHaveAttribute("aria-disabled", "true"),
    );
  });
});

describe("availability of a night", () => {
  const slot = (date: string, time: string) => ({ date, time, available: true, type: "free" });
  // As the API answers: a service that opens at 00:00 is in the grid of the day it opens.
  const grid = (date: string) => {
    const next = date === FRI ? SAT : SUN;
    return {
      dinner: [slot(date, "23:30"), slot(next, "00:30")],
      late: [slot(date, "00:00"), slot(date, "02:00")],
    };
  };
  const routes = {
    "GET /v1/venues/v1/availability": (req: RecordedRequest) => ({
      body: { availability: grid(query(req).get("date")!) },
    }),
  };

  it("takes the times after midnight of a service that opens at 00:00 from the next day's grid", async () => {
    const s = setup(<AvailabilityView venueId="v1" />, { services: [DINNER, LATE], routes });

    expect(await screen.findByRole("button", { name: "02:00, next day" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "00:00, next day" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "00:30, next day" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "02:00" })).not.toBeInTheDocument();
    expect(s.asked("availability").map((q) => q.date).sort()).toEqual([FRI, SAT]);

    await s.user.click(screen.getByRole("button", { name: "02:00, next day" }));
    const dialog = await screen.findByRole("dialog", { name: "New reservation" });
    expect(dialog).toHaveAccessibleDescription(
      "Saturday, December 26 at 02:00, after midnight on the night of Friday, December 25",
    );
    expect(await create(s, dialog)).toMatchObject({ date: SAT, time: "02:00" });
  });

  it("asks for one grid where no service opens before the day change", async () => {
    const s = setup(<AvailabilityView venueId="v1" />, {
      routes: {
        "GET /v1/venues/v1/availability": { body: { availability: { dinner: [slot(FRI, "23:30")] } } },
      },
    });

    expect(await screen.findByRole("button", { name: "23:30" })).toBeInTheDocument();
    expect(s.asked("availability")).toEqual([{ date: FRI, partySize: "2" }]);
  });
});

describe("pacing of a night", () => {
  const pacing = (slots: [string, number][]) => slots.map(([time, covers]) => ({ time, covers, capacity: 8 }));

  it("counts the night's own services past midnight, and one that opens at 00:00 from the next day", async () => {
    const s = setup(<PacingView venueId="v1" />, {
      services: [DINNER, LATE],
      routes: {
        "GET /v1/venues/v1/pacing": (req) => {
          const own = query(req).get("date") === FRI;
          return {
            body: {
              pacing: [
                { service: "dinner", slots: pacing([["23:30", own ? 2 : 6], ["00:30", own ? 4 : 6]]) },
                { service: "late", slots: pacing([["02:00", own ? 7 : 3]]) },
              ],
            },
          };
        },
      },
    });

    expect(await screen.findByText("Peak 4/8 at 00:30, next day")).toBeInTheDocument();
    expect(screen.getByText("Peak 3/8 at 02:00, next day")).toBeInTheDocument();
    expect(screen.getByText(/Night of Friday, December 25/)).toBeInTheDocument();
    expect(screen.getByText("+1: after midnight, on Saturday, December 26")).toBeInTheDocument();
    expect(s.asked("pacing").map((q) => q.date).sort()).toEqual([FRI, SAT]);
  });
});

describe("the pre-shift sheet of a night", () => {
  it("lists the night in the order it happens", async () => {
    const s = setup(<PreShiftView venueId="v1" />, {
      nights: { [FRI]: [booking("Eva", FRI, "23:30"), booking("Ana", SAT, "00:30")] },
    });

    await screen.findByText("Ana");
    const rows = [...document.querySelectorAll("[data-slot=preshift-row]")].map((row) => row.textContent);
    expect(rows[0]).toContain("23:30");
    expect(rows[1]).toContain("00:30+1, next day");
    expect(s.asked("agenda")[0]).toEqual({ night: FRI });
  });
});

describe("the floor plan after midnight", () => {
  const routes = { "GET /v1/venues/v1/floor": { body: { tables: [{ ...TABLES[0], occupied: false }] } } };

  it("follows the venue's clock on the night running", async () => {
    const s = setup(<FloorView venueId="v1" />, { routes });

    await waitFor(() => expect(s.asked("floor").length).toBeGreaterThan(0));
    expect(s.asked("floor")[0]).toEqual({ night: FRI, time: "00:30" });
    expect(screen.getByLabelText("Date")).toHaveValue(FRI);
    expect(screen.getByLabelText("Time")).toHaveValue("00:30");
    expect(screen.getByText("00:30 is after midnight, on Saturday, December 26.")).toBeInTheDocument();
    expect(s.asked("agenda")[0]).toEqual({ night: FRI });
  });

  it("reads a picked time of a night as that night's", async () => {
    window.history.replaceState(null, "", "/?date=2027-01-08");
    const s = setup(<FloorView venueId="v1" />, { routes });
    await waitFor(() => expect(s.asked("floor").length).toBeGreaterThan(0));

    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "01:15" } });

    await waitFor(() => expect(s.asked("floor").at(-1)).toEqual({ night: "2027-01-08", time: "01:15" }));
    expect(screen.getByText("01:15 is after midnight, on Saturday, January 9.")).toBeInTheDocument();
  });

  it("marks the allergies of a guest still seated from the night before the day change", async () => {
    vi.setSystemTime(at(SAT, "05:10"));
    const dietary = { allergens: ["nuts" as const], diets: [], note: "", consented: true as const };
    setup(<FloorView venueId="v1" />, {
      nights: {
        [FRI]: [booking("Eva", SAT, "04:00", { status: "seated", dietary: { ...dietary, recordedAt: "", recordedBy: null } })],
      },
      routes: {
        "GET /v1/venues/v1/floor": {
          body: { tables: [{ ...TABLES[0], occupied: true, reservationId: "Eva", guestName: "Eva", partySize: 2 }] },
        },
      },
    });

    expect(await screen.findByRole("button", { name: /Table 1 Eva .*Has allergy information/ })).toBeInTheDocument();
  });
});

describe("while the venue's day is not known", () => {
  it("shows no day and asks for none", async () => {
    const api = mockApi({});
    let answer!: (res: Response) => void;
    const fetchMock = vi.mocked(fetch);
    const before = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      String(input).endsWith("/config") ? new Promise<Response>((resolve) => (answer = resolve)) : before(input, init),
    );
    renderWithApp(<AgendaView venueId="v1" />);
    await act(() => vi.advanceTimersByTimeAsync(1_000));

    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(screen.queryByLabelText("Date")).not.toBeInTheDocument();
    expect(api.calls("GET", "/v1/venues/v1/agenda")).toHaveLength(0);

    await act(async () => answer(new Response(JSON.stringify({ dayChangeTime: "05:00" }))));
    expect(await screen.findByLabelText("Date")).toBeInTheDocument();
  });

  // The bookings and their allergies matter more than the one venue in many that moved its day change.
  it("takes the engine's default day change, and still shows the night, when the config cannot be read", async () => {
    const s = setup(<AgendaView venueId="v1" />, {
      nights: { [FRI]: [booking("Ana", SAT, "00:30")] },
      routes: { "GET /v1/venues/v1/config": { status: 500, body: {} } },
    });

    expect(await screen.findByText("Ana")).toBeInTheDocument();
    expect(s.asked("agenda")).toEqual([{ night: FRI }]);
  });
});
