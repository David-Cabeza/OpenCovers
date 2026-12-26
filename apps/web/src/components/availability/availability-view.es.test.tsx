import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { longDate, todayIso } from "@/lib/date";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { AvailabilityView } from "./availability-view";

describe("AvailabilityView in Spanish", () => {
  beforeEach(() => useUiStore.setState({ locale: "es" }));
  afterEach(resetApiMocks);

  it("shows the title, the plural subtitle, the slot count and the date in Spanish", async () => {
    mockApi({
      "GET /v1/venues/v1/availability": {
        body: {
          availability: {
            dinner: [
              { date: todayIso(), time: "20:00", available: true, type: "standard" },
              { date: todayIso(), time: "20:15", available: false, type: "standard" },
            ],
          },
        },
      },
      "GET /v1/venues/v1/tables": { body: { tables: [] } },
    });
    renderWithApp(<AvailabilityView venueId="v1" />);

    expect(await screen.findByRole("heading", { name: "dinner" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Disponibilidad" })).toBeInTheDocument();
    expect(screen.getByText(/Elige una hora libre para reservar mesa para 2 comensales\./)).toBeInTheDocument();
    expect(screen.getByText(longDate(todayIso()))).toBeInTheDocument();
    expect(screen.getByText("1 de 2 libres")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Más comensales" })).toBeInTheDocument();

    expect(screen.queryByRole("heading", { name: "Availability" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More guests" })).not.toBeInTheDocument();
  });

  it.each([
    ["with zones", ["Sala", "Terraza"], "Ninguna mesa libre, ni juntando varias de la misma zona, sirve para este grupo."],
    ["without zones", ["", ""], "Ninguna mesa libre, ni combinando varias, sirve para el grupo."],
  ])("says why no table fits in a venue %s", async (_name, zones, text) => {
    mockApi({
      "GET /v1/venues/v1/availability": {
        body: { availability: { dinner: [{ date: todayIso(), time: "20:15", available: false, type: "standard" }] } },
      },
      "GET /v1/venues/v1/tables": { body: { tables: zones.map((zone, i) => ({ id: `t${i}`, name: `Mesa ${i}`, seats: 4, zone })) } },
      "GET /v1/venues/v1/availability/explain": {
        body: { available: false, reasons: [{ code: "no_suitable_table", message: "x", details: {} }], nearest: [] },
      },
    });
    renderWithApp(<AvailabilityView venueId="v1" />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "20:15" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });
});
