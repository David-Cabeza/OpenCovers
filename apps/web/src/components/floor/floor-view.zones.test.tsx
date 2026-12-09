import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FloorTable } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { FloorView } from "./floor-view";

function table(id: string, name: string, zone: string, posX: number, extra: Partial<FloorTable> = {}): FloorTable {
  return { id, name, zone, posX, posY: 0, seats: 4, shape: "round", rotation: 0, occupied: false, ...extra };
}

const TABLES = [
  table("s1", "Table 1", "Sala", 0, { occupied: true, reservationId: "r1", guestName: "Ana", partySize: 3 }),
  table("s2", "Table 2", "Sala", 120),
  table("t1", "Patio 1", "Terraza", 600),
  table("n1", "Loose 1", "", 900),
];

const RESERVATION = {
  id: "r1",
  guest: { name: "Ana", contact: "ana@example.com" },
  partySize: 3,
  date: "2026-11-18",
  time: "20:00",
  service: "dinner",
  status: "seated",
  tables: ["s1"],
  bookedVia: "staff",
  version: 2,
};

function setup(tables: FloorTable[] = TABLES, agenda: unknown[] = []) {
  const api = mockApi({
    "GET /v1/venues/v1/floor": { body: { tables } },
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    "GET /v1/venues/v1/agenda": { body: { reservations: agenda } },
    "GET /v1/venues/v1/reservations/r1": { body: RESERVATION },
    "POST /v1/venues/v1/reservations/r1/modify": { body: RESERVATION },
    "GET /v1/venues/v2/floor": { body: { tables } },
    "GET /v1/venues/v2/floor-items": { body: { items: [] } },
    "GET /v1/venues/v2/config": { body: { dayChangeTime: "00:00" } },
  });
  const view = renderWithApp(<FloorView venueId="v1" />);
  return { api, view, user: userEvent.setup() };
}

const picker = () => screen.findByRole("group", { name: /^(Zone|Zona)$/ });
const options = async () => within(await picker()).getAllByRole("button");
const zoneButton = async (name: RegExp) => within(await picker()).getByRole("button", { name });
const onPlan = () => ["Table 1", "Table 2", "Patio 1", "Loose 1"].filter((name) => screen.queryAllByTitle(name).length > 0);
const query = () => new URLSearchParams(window.location.search);

describe("FloorView zones", () => {
  beforeEach(() => window.history.replaceState(null, "", "/?view=floor"));
  afterEach(() => {
    resetApiMocks();
    window.history.replaceState(null, "", "/");
  });

  it("offers all, each zone by name and the tables with none, with how many of each are occupied", async () => {
    setup();
    expect((await options()).map((b) => b.textContent)).toEqual([
      "All 1/41 of 4 occupied",
      "Sala 1/21 of 2 occupied",
      "Terraza 0/10 of 1 occupied",
      "No zone 0/10 of 1 occupied",
    ]);
    expect(await zoneButton(/^All/)).toHaveAttribute("aria-pressed", "true");
  });

  it("offers no 'No zone' when every table has one", async () => {
    setup(TABLES.slice(0, 3));
    expect(await options()).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /No zone/ })).not.toBeInTheDocument();
  });

  it.each([
    ["in one zone", TABLES.slice(0, 2)],
    ["with no zone at all", [table("a", "Table 1", "", 0), table("b", "Table 2", "", 120)]],
  ])("offers nothing when every table is %s", async (_, tables) => {
    setup(tables);
    expect(await screen.findByText("Free")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Zone" })).not.toBeInTheDocument();
  });

  it("shows only the tables of the chosen zone, from the keyboard too, and counts them", async () => {
    const { user } = setup();
    (await zoneButton(/^Terraza/)).focus();
    await user.keyboard("{Enter}");
    expect(await zoneButton(/^Terraza/)).toHaveAttribute("aria-pressed", "true");
    expect(onPlan()).toEqual(["Patio 1"]);
    expect(screen.getByText("Free").nextElementSibling).toHaveTextContent("1");
    expect(screen.getByText("Occupied").nextElementSibling).toHaveTextContent("0");
    expect(screen.getByText("0 guests at tables")).toBeInTheDocument();

    await user.click(await zoneButton(/^No zone/));
    expect(onPlan()).toEqual(["Loose 1"]);
    await user.click(await zoneButton(/^All/));
    expect(onPlan()).toEqual(["Table 1", "Table 2", "Patio 1", "Loose 1"]);
    expect(query().has("zone")).toBe(false);
  });

  it("keeps the choice in the address through a change of date and time and a reload", async () => {
    const { user, view } = setup();
    await user.click(await zoneButton(/^Terraza/));
    expect(query().get("zone")).toBe("Terraza");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2027-01-15" } });
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "21:00" } });
    await waitFor(() => expect(onPlan()).toEqual(["Patio 1"]));
    view.unmount();
    renderWithApp(<FloorView venueId="v1" />);
    expect(await zoneButton(/^Terraza/)).toHaveAttribute("aria-pressed", "true");
    expect(query().get("view")).toBe("floor");
  });

  it("shows every table when the address names a zone the venue does not have", async () => {
    window.history.replaceState(null, "", "/?zone=Patio&zoneVenue=v1");
    setup();
    expect(await zoneButton(/^All/)).toHaveAttribute("aria-pressed", "true");
    expect(onPlan()).toHaveLength(4);
    await waitFor(() => expect(query().toString()).toBe(""));
  });

  it("cuts the room's elements at the edge of a chosen zone", async () => {
    const { user } = setup();
    expect(screen.queryByTestId("floor-items-clip")).not.toBeInTheDocument();
    await user.click(await zoneButton(/^Sala/));
    expect(screen.getByTestId("floor-items-clip").style.width).toMatch(/px$/);
  });

  it("does not carry the zone to another venue that has one of the same name", async () => {
    const { user, view } = setup();
    await user.click(await zoneButton(/^Terraza/));
    view.unmount();
    renderWithApp(<FloorView venueId="v2" />);
    expect(await zoneButton(/^All/)).toHaveAttribute("aria-pressed", "true");
  });

  it("still moves a booking to a table of a zone that is not on screen, and names the tables it holds there", async () => {
    const { user, api } = setup();
    await user.click(await zoneButton(/^Sala/));
    const node = await screen.findByLabelText("Table 1 Ana 3 pax, 3 guests");
    act(() => node.focus());
    fireEvent.click(await screen.findByRole("button", { name: "Move to…" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Move to Patio 1" }));
    await waitFor(() => expect(api.calls("POST", "/v1/venues/v1/reservations/r1/modify")[0]?.body).toMatchObject({ tables: ["t1"] }));
  });

  describe("allergies in a zone that is not on screen", () => {
    const booking = (dietary: object) => ({
      ...RESERVATION,
      dietary: { diets: [], allergens: [], note: "", consented: true, recordedAt: "2026-11-18T10:00:00Z", consentVersion: null, recordedBy: null, ...dietary },
    });

    it("stays marked on the zone's button whichever zone is chosen, without saying what it is", async () => {
      const { user } = setup(TABLES, [booking({ allergens: ["peanuts"] })]);
      await user.click(await zoneButton(/^Terraza/));
      expect(await zoneButton(/^Sala.*has allergy information$/)).toBeVisible();
      for (const name of [/^All/, /^Terraza/, /^No zone/]) expect(await zoneButton(name)).not.toHaveAccessibleName(/allergy/);
      expect(window.location.href).not.toMatch(/peanut|allerg/i);
    });

    it("is not claimed for a diet alone", async () => {
      setup(TABLES, [booking({ diets: ["vegan"] })]);
      await screen.findByLabelText(/Has a diet recorded/);
      expect(await zoneButton(/^Sala/)).not.toHaveAccessibleName(/allergy/);
    });
  });

  it("reads in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    setup();
    expect((await options()).map((b) => b.textContent)).toEqual([
      "Todas 1/41 de 4 ocupadas",
      "Sala 1/21 de 2 ocupadas",
      "Terraza 0/10 de 1 ocupadas",
      "Sin zona 0/10 de 1 ocupadas",
    ]);
    useUiStore.setState({ locale: "en" });
  });
});
