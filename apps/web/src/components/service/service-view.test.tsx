import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { FloorTable, Reservation } from "@/lib/api";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { ServiceView } from "./service-view";

const table = (over: Partial<FloorTable> = {}): FloorTable => ({
  id: "t1", name: "Table 1", seats: 2, zone: "", shape: "round", posX: 0, posY: 0, rotation: 0, occupied: false, ...over,
});

const booking = (over: Partial<Reservation> = {}): Reservation => ({
  id: "r1", venueId: "v1", date: "2030-01-01", time: "21:00", service: "dinner", partySize: 2, status: "booked",
  version: 1, bookedVia: "staff", guest: { name: "Ana Ruiz", contact: "ana@example.com" }, tables: ["t2"],
  commentary: "Anniversary",
  dietary: { allergens: ["peanuts"], diets: [], note: "", consentVersion: null, consented: true, recordedAt: "2029-12-01T00:00:00Z", recordedBy: "x" },
  ...over,
} as Reservation);

function setup() {
  mockApi({
    "GET /v1/venues/v1/agenda": { body: { reservations: [booking(), booking({ id: "r2", time: "22:00", status: "seated", guest: { name: "Bo" }, commentary: "", dietary: undefined, tables: ["t1"] })] } },
    "GET /v1/venues/v1/floor": { body: { tables: [table({ occupied: true, reservationId: "r2", partySize: 2, guestName: "Bo" }), table({ id: "t2", name: "Table 2", posX: 200 })] } },
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
  });
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <ServiceView venueId="v1" />
    </NavigationProvider>,
  );
  return userEvent.setup();
}

const list = () => screen.getByRole("region", { name: "Tonight's reservations" });
/** The screen draws once the venue's day is known. */
const drawn = () => screen.findByRole("region", { name: "Tonight's reservations" });

describe("ServiceView", () => {
  afterEach(resetApiMocks);

  it("lists who is to arrive, with the note and only a mark for the allergy", async () => {
    setup();
    await drawn();
    const row = await within(list()).findByRole("button", { name: /Ana Ruiz/ });
    expect(row).toHaveTextContent("Anniversary");
    expect(row).toHaveTextContent("Allergy");
    expect(row).not.toHaveTextContent(/peanut/i);
    expect(within(list()).queryByRole("button", { name: /Bo/ })).not.toBeInTheDocument();
  });

  it("opens a booking from the list, in full, and picks its table on the plan", async () => {
    const user = setup();
    await drawn();
    await user.click(await within(list()).findByRole("button", { name: /Ana Ruiz/ }));
    expect(within(list()).getByRole("heading", { name: "Ana Ruiz" })).toBeInTheDocument();
    expect(list()).toHaveTextContent(/peanut/i);
    expect(screen.getByRole("button", { name: /Table 2/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(list()).getByRole("button", { name: "Seat" })).toBeInTheDocument();
  });

  it("answers a tap on a table: its booking, or that it is free and who comes next", async () => {
    const user = setup();
    await drawn();
    await within(list()).findByRole("button", { name: /Ana Ruiz/ });
    await user.click(await screen.findByRole("button", { name: /Table 1/ }));
    expect(within(list()).getByRole("heading", { name: "Bo" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Table 2/ }));
    expect(list()).toHaveTextContent("Table 2 is free");
    expect(list()).toHaveTextContent("Next here: Ana Ruiz at 21:00");
  });
});

describe("ServiceView with a table held by a party that tonight's list does not have", () => {
  afterEach(resetApiMocks);

  const held = (over: Partial<Reservation>, read?: { status: number; body: unknown }) => {
    const party = booking({ id: "away", status: "seated", guest: { name: "Bo" }, commentary: "", dietary: undefined, tables: ["t1"], ...over });
    let here = true;
    const api = mockApi({
      "GET /v1/venues/v1/agenda": { body: { reservations: [] } },
      "GET /v1/venues/v1/floor": () => ({
        body: { tables: [table(here ? { occupied: true, reservationId: "away", partySize: 2, guestName: "Bo" } : {})] },
      }),
      "GET /v1/venues/v1/floor-items": { body: { items: [] } },
      "GET /v1/venues/v1/reservations/away": () => read ?? { body: { ...party, status: here ? "seated" : "attended" } },
      "POST /v1/venues/v1/reservations/away/status": () => {
        here = false;
        return { body: { ...party, status: "attended", version: 2 } };
      },
    });
    renderWithApp(
      <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
        <ServiceView venueId="v1" />
      </NavigationProvider>,
    );
    return { user: userEvent.setup(), api };
  };
  const expectNoOffer = () => {
    expect(list()).not.toHaveTextContent(/is free|Nothing else booked/);
    expect(within(list()).queryByRole("button", { name: "Seat a walk-in" })).not.toBeInTheDocument();
  };

  it.each([
    { who: "a party of the next night, seated just before the day changes", over: { date: "2030-01-02", time: "00:00" } },
    { who: "a party of last night, still within its time", over: { date: "2029-12-31", time: "23:00" } },
  ])("shows $who, and marks it as attended from there", async ({ over }) => {
    const { user, api } = held(over);
    await drawn();
    await user.click(await screen.findByRole("button", { name: /Table 1/ }));
    expect(await within(list()).findByRole("heading", { name: "Bo" })).toBeInTheDocument();
    expect(list()).toHaveTextContent("Seated");
    expectNoOffer();

    await user.click(within(list()).getByRole("button", { name: "Mark as attended" }));
    expect(await within(list()).findByText("Table 1 is free")).toBeInTheDocument();
    expect(api.calls("POST", "/v1/venues/v1/reservations/away/status").map((r) => r.body)).toEqual([{ status: "attended" }]);
  });

  it("says that the table is taken, and by whom, when the booking cannot be read", async () => {
    const { user } = held({}, { status: 500, body: {} });
    await drawn();
    await user.click(await screen.findByRole("button", { name: /Table 1/ }));
    expect(within(list()).getByRole("heading", { name: "Table 1 is taken" })).toBeInTheDocument();
    expect(list()).toHaveTextContent("Bo");
    expectNoOffer();
    expect(await within(list()).findByRole("alert")).toBeInTheDocument();
    expectNoOffer();
  });

  it("does not say under the mouse that nothing is booked there", async () => {
    const { user } = held({});
    await drawn();
    await user.hover(await screen.findByRole("button", { name: /Table 1/ }));
    const preview = await waitFor(() => {
      const found = document.querySelector("[data-slot=table-preview]");
      expect(found).not.toBeNull();
      return found;
    });
    expect(preview).toHaveTextContent("Bo");
    expect(preview).not.toHaveTextContent("Nothing else booked");
  });
});

describe("ServiceView with a party its tables do not seat", () => {
  afterEach(resetApiMocks);

  it("marks it in the list and beside the button that seats it, which still works", async () => {
    mockApi({
      "GET /v1/venues/v1/agenda": { body: { reservations: [booking({ partySize: 8, tables: ["t2"] }), booking({ id: "r2", guest: { name: "Bo" }, partySize: 2, tables: ["t1"] })] } },
      "GET /v1/venues/v1/floor": { body: { tables: [table(), table({ id: "t2", name: "Table 2", seats: 4, posX: 200 })] } },
      "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    });
    renderWithApp(
      <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
        <ServiceView venueId="v1" />
      </NavigationProvider>,
    );
    const user = userEvent.setup();
    await drawn();
    const row = await within(list()).findByRole("button", { name: /Ana Ruiz/ });
    expect(row).toHaveTextContent("4 seats short");
    expect(within(list()).getByRole("button", { name: /Bo/ })).not.toHaveTextContent("short");
    await user.click(row);
    expect(list()).toHaveTextContent("4 seats short");
    expect(within(list()).getByRole("button", { name: "Seat" })).toBeEnabled();
  });

  it("marks a booking with nothing else to show, and not one that has no table at all", async () => {
    const plain = { partySize: 8, dietary: undefined, lateMinutes: null, commentary: "" };
    mockApi({
      "GET /v1/venues/v1/agenda": { body: { reservations: [booking({ ...plain, tables: ["t2"] }), booking({ ...plain, id: "r2", guest: { name: "Bo" }, tables: [] })] } },
      "GET /v1/venues/v1/floor": { body: { tables: [table({ id: "t2", name: "Table 2", seats: 4 })] } },
      "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    });
    renderWithApp(
      <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
        <ServiceView venueId="v1" />
      </NavigationProvider>,
    );
    const user = userEvent.setup();
    await drawn();
    expect(await within(list()).findByRole("button", { name: /Ana Ruiz/ })).toHaveTextContent("4 seats short");
    const without = within(list()).getByRole("button", { name: /Bo/ });
    expect(without).not.toHaveTextContent("short");
    await user.click(without);
    expect(list()).toHaveTextContent("No table");
    expect(list()).not.toHaveTextContent("short");
  });
});

describe("ServiceView by finger and mouse", () => {
  afterEach(resetApiMocks);

  it("says on the plan who is next at a table, and under the mouse who it is", async () => {
    const user = setup();
    await drawn();
    const free = await screen.findByRole("button", { name: /^Table 2/ });
    expect(free).toHaveTextContent("21:00");
    await user.hover(free);
    expect(document.querySelector('[data-slot="table-preview"]')).toHaveTextContent("21:00 · Ana Ruiz");
  });
});
