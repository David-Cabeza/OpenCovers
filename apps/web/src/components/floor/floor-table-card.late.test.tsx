import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { FloorTable, Reservation } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { FloorView } from "./floor-view";

const RES = "GET /v1/venues/v1/reservations/r1";
const ACK = "POST /v1/venues/v1/reservations/r1/late/acknowledge";

const TABLE: FloorTable = {
  id: "t1",
  name: "Table 1",
  seats: 2,
  zone: "",
  shape: "round",
  posX: 0,
  posY: 0,
  rotation: 0,
  occupied: true,
  reservationId: "r1",
  partySize: 4,
  guestName: "Ana",
};

const NOTICE = { lateMinutes: 20, lateReportedAt: "2026-11-18T20:30:00Z", lateAcknowledgedAt: null };

function reservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: "r1",
    venueId: "v1",
    date: "2026-11-18",
    time: "21:00",
    service: "dinner",
    partySize: 4,
    status: "booked",
    version: 3,
    bookedVia: "phone",
    guest: { name: "Ana Pérez", contact: "ana@example.test", consent: "granted" },
    tables: ["t1"],
    ...overrides,
  };
}

async function openCard(initial: Reservation, role: "read" | "write" | "admin" = "write") {
  const state = { current: initial };
  const api = mockApi({
    "GET /v1/venues/v1/floor": { body: { tables: [TABLE] } },
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    [RES]: () => ({ body: state.current }),
    [ACK]: () => {
      state.current = { ...state.current, version: 4, lateAcknowledgedAt: "2026-11-18T20:40:00Z" };
      return { body: state.current };
    },
  });
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role }}>
      <FloorView venueId="v1" />
    </NavigationProvider>,
  );
  const user = userEvent.setup();
  await user.hover(await screen.findByLabelText("Table 1 Ana 4 pax, 4 guests"));
  const card = await screen.findByRole("dialog", { name: "Reservation for Ana" });
  await screen.findByText("ana@example.test");
  return { api, card, user };
}

describe("late notice on the table card", () => {
  beforeEach(() => useUiStore.setState({ locale: "en" }));
  afterEach(resetApiMocks);

  it("shows the expected arrival and that nobody has seen it for a booked reservation", async () => {
    const { card } = await openCard(reservation(NOTICE), "read");
    expect(card).toHaveTextContent("Arrives about 21:20 (20 min late)");
    expect(card).toHaveTextContent("Not seen yet");
  });

  it("shows nothing for a seated reservation", async () => {
    const { card } = await openCard(reservation({ ...NOTICE, status: "seated" }));
    expect(card).not.toHaveTextContent("Arrives about");
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
  });

  it("shows nothing without lateMinutes", async () => {
    const { card } = await openCard(reservation());
    expect(card).not.toHaveTextContent("Arrives about");
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
    cleanup();
  });

  it("lets a write role mark it as seen", async () => {
    const { api, card, user } = await openCard(reservation(NOTICE), "write");
    await user.click(await screen.findByRole("button", { name: "Mark as seen" }));
    await waitFor(() => expect(card).toHaveTextContent("Seen by staff"));
    expect(api.calls("POST", "/v1/venues/v1/reservations/r1/late/acknowledge")[0].body).toEqual({ version: 3 });
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
  });

  it("does not offer the button to a read role", async () => {
    const { card } = await openCard(reservation(NOTICE), "read");
    expect(card).toHaveTextContent("Not seen yet");
    expect(screen.queryByRole("button", { name: "Mark as seen" })).not.toBeInTheDocument();
  });
});
