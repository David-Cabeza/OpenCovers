import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { Reservation } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { AgendaView } from "./agenda-view";
import { expectedArrival } from "./late-notice";

function reservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: "r1",
    venueId: "v1",
    date: "2026-11-20",
    time: "19:00",
    service: "dinner",
    partySize: 2,
    status: "booked",
    version: 3,
    bookedVia: "widget",
    guest: { name: "Jane Doe", contact: "jane@example.com", consent: "unknown" },
    ...overrides,
  };
}

const AGENDA = "GET /v1/venues/v1/agenda";
const ACK = "POST /v1/venues/v1/reservations/r1/late/acknowledge";
const NOTICE = { lateMinutes: 20, lateReportedAt: "2026-11-20T18:30:00Z", lateAcknowledgedAt: null };

function show(initial: Reservation, role: "read" | "write" | "admin" = "write", extra: (state: { current: Reservation }) => Parameters<typeof mockApi>[0] = () => ({})) {
  const state = { current: initial };
  const api = mockApi({
    [AGENDA]: () => ({ body: { reservations: [state.current] } }),
    "GET /v1/venues/v1/tables": { body: { tables: [] } },
    ...extra(state),
  });
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role }}>
      <AgendaView venueId="v1" />
    </NavigationProvider>,
  );
  return { api, state, user: userEvent.setup() };
}

describe("expectedArrival", () => {
  it("adds the minutes to the start", () => {
    expect(expectedArrival("19:00", 20)).toEqual({ time: "19:20", nextDay: false });
  });

  it("wraps past midnight and says it is the next day", () => {
    expect(expectedArrival("23:50", 20)).toEqual({ time: "00:10", nextDay: true });
  });
});

describe("late notice on the agenda", () => {
  beforeEach(() => useUiStore.setState({ locale: "en" }));
  afterEach(() => {
    resetApiMocks();
    window.history.replaceState(null, "", "/");
  });

  it("shows nothing without a notice", async () => {
    show(reservation());
    await screen.findByText("Jane Doe");
    expect(screen.queryByText(/min late/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
  });

  it("shows nothing once the booking is no longer booked", async () => {
    show(reservation({ ...NOTICE, status: "seated" }));
    await screen.findByText("Jane Doe");
    expect(screen.queryByText(/min late/)).not.toBeInTheDocument();
  });

  it("shows the expected time, the minutes and the unseen state, and never a table promise", async () => {
    show(reservation(NOTICE));
    const notice = (await screen.findByText("Arrives about 19:20 (20 min late)")).closest("[data-slot=late-notice]") as HTMLElement;
    expect(within(notice).getByText(/Not seen yet/)).toBeInTheDocument();
    expect(notice.textContent).not.toMatch(/held|hold|kept/i);
    expect(within(notice).getByRole("button", { name: "Mark as seen" })).toBeInTheDocument();
  });

  it("shows the clock time of the next day when the arrival passes midnight", async () => {
    show(reservation({ ...NOTICE, time: "23:50" }));
    expect(await screen.findByText("Arrives about 00:10 (next day) (20 min late)")).toBeInTheDocument();
  });

  it("shows a seen notice with no button", async () => {
    show(reservation({ ...NOTICE, lateAcknowledgedAt: "2026-11-20T18:35:00Z" }));
    expect(await screen.findByText(/Seen by staff/)).toBeInTheDocument();
    expect(screen.queryByText(/Not seen yet/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
  });

  it("hides the button from the read role but keeps the notice", async () => {
    show(reservation(NOTICE), "read");
    expect(await screen.findByText(/Not seen yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
  });

  it.each(["write", "admin"] as const)("lets the %s role mark it as seen, with the version and an idempotency key", async (role) => {
    const { api, user } = show(reservation(NOTICE), role, (state) => ({
      [ACK]: () => {
        state.current = { ...state.current, version: 4, lateAcknowledgedAt: "2026-11-20T18:40:00Z" };
        return { body: state.current };
      },
    }));

    await user.click(await screen.findByRole("button", { name: "Mark as seen" }));

    await waitFor(() => expect(screen.getByText(/Seen by staff/)).toBeInTheDocument());
    const [call] = api.calls("POST", "/v1/venues/v1/reservations/r1/late/acknowledge");
    expect(call.body).toEqual({ version: 3 });
    expect(call.headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByText("Marked as seen.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
  });

  it.each(["reservation_changed", "invalid_transition"])("reloads the agenda on %s", async (code) => {
    const { api, user } = show(reservation(NOTICE), "write", () => ({
      [ACK]: { status: 409, body: { code, message: code } },
    }));
    await user.click(await screen.findByRole("button", { name: "Mark as seen" }));

    expect(await screen.findByText("This notice changed. The agenda was reloaded.")).toBeInTheDocument();
    await waitFor(() => expect(api.calls("GET", "/v1/venues/v1/agenda").length).toBeGreaterThan(1));
  });
});

describe("late notice in Spanish", () => {
  beforeEach(() => useUiStore.setState({ locale: "es" }));
  afterEach(() => {
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
  });

  it("reads in Spanish and never says correo", async () => {
    show(reservation(NOTICE));
    expect(await screen.findByText("Llega hacia las 19:20 (20 min de retraso)")).toBeInTheDocument();
    expect(screen.getByText(/Sin ver/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar como vista" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/correo/i);
  });
});
