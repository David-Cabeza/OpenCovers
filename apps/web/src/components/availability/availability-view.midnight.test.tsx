import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { AvailabilityView } from "./availability-view";

const NIGHT = "2030-01-01";
const NEXT = "2030-01-02";

const slot = (time: string, available = true) => ({ time, available, type: "free" });

/** A service that crosses midnight: the grid of a night holds times of the next calendar day. */
function setup({ openStart = "19:00", slots = [slot("23:30"), slot("00:00", false), slot("00:30")] } = {}) {
  window.history.replaceState(null, "", `/?date=${NIGHT}`);
  const api = mockApi({
    "GET /v1/venues/v1/availability": { body: { availability: { dinner: slots } } },
    "GET /v1/venues/v1/services": {
      body: { services: [{ name: "dinner", openStart, openEnd: "01:00", days: [1, 2, 3, 4, 5, 6, 7] }] },
    },
    "GET /v1/venues/v1/tables": { body: { tables: [] } },
    "GET /v1/venues/v1/agenda": { body: { reservations: [] } },
    // As the API answers: its nearest times are of the date asked about, so for a time after midnight they are
    // the evening of the following night.
    "GET /v1/venues/v1/availability/explain": (req) => ({
      body: {
        available: false,
        reasons: [{ code: "no_suitable_table", message: "No table fits 2 guests.", details: {} }],
        nearest: req.path.includes(`date=${NEXT}`) ? ["19:00"] : ["23:30"],
      },
    }),
    "POST /v1/venues/v1/reservations": { body: { id: "r1", tables: [] } },
  });
  renderWithApp(<AvailabilityView venueId="v1" />);
  return { api, user: userEvent.setup() };
}

type Setup = ReturnType<typeof setup>;

async function create({ api, user }: Setup) {
  const dialog = await screen.findByRole("dialog", { name: "New reservation" });
  await user.click(within(dialog).getByRole("button", { name: "Create reservation" }));
  await waitFor(() => expect(api.writes()).toHaveLength(1));
  return api.writes()[0].body;
}

afterEach(() => {
  resetApiMocks();
  window.history.replaceState(null, "", "/");
});

describe("AvailabilityView with a service that crosses midnight", () => {
  it("books a time after midnight on the next day, and says so", async () => {
    const s = setup();
    await s.user.click(await screen.findByRole("button", { name: "00:30, next day" }));
    expect(
      await screen.findByText("Wednesday, January 2 at 00:30, after midnight on the night of Tuesday, January 1"),
    ).toBeInTheDocument();
    expect(await create(s)).toMatchObject({ date: NEXT, time: "00:30" });
  });

  it("books a time before midnight on the day shown", async () => {
    const s = setup();
    await s.user.click(await screen.findByRole("button", { name: "23:30" }));
    expect(await screen.findByText("Tuesday, January 1 at 23:30")).toBeInTheDocument();
    expect(await create(s)).toMatchObject({ date: NIGHT, time: "23:30" });
  });

  it("says which day the marked times are", async () => {
    setup();
    expect(await screen.findByText("+1: after midnight, on Wednesday, January 2")).toBeInTheDocument();
  });

  it("explains a time after midnight on its own date and offers the free times of the same night", async () => {
    const s = setup();
    await s.user.click(await screen.findByRole("button", { name: "00:00, next day" }));
    const why = await screen.findByRole("dialog", { name: "Why 00:00 the next day is not available" });
    await within(why).findByText("No table fits 2 guests.");
    expect(s.api.requests.find((r) => r.path.includes("/explain"))?.path).toContain(`date=${NEXT}&time=00:00`);
    expect(within(why).queryByRole("button", { name: "19:00" })).not.toBeInTheDocument();
    expect(within(why).getByRole("button", { name: "23:30" })).toBeInTheDocument();

    await s.user.click(within(why).getByRole("button", { name: "00:30, next day" }));
    expect(await create(s)).toMatchObject({ date: NEXT, time: "00:30" });
  });

  it("books a nearest time before midnight on the day shown", async () => {
    const s = setup({ slots: [slot("23:15", false), slot("23:30")] });
    await s.user.click(await screen.findByRole("button", { name: "23:15" }));
    const why = await screen.findByRole("dialog", { name: "Why 23:15 is not available" });
    await s.user.click(await within(why).findByRole("button", { name: "23:30" }));
    expect(await create(s)).toMatchObject({ date: NIGHT, time: "23:30" });
  });

  // Overlapping services can rule out every start of a service before midnight, so its first slot is already
  // the next day. Its opening time still says so.
  it("goes by the service's opening, not by the first time of the grid", async () => {
    const s = setup({ openStart: "23:00", slots: [slot("00:00"), slot("00:30")] });
    await s.user.click(await screen.findByRole("button", { name: "00:00, next day" }));
    expect(await create(s)).toMatchObject({ date: NEXT, time: "00:00" });
  });

  describe("in Spanish", () => {
    beforeEach(() => useUiStore.setState({ locale: "es" }));

    it("says the times after midnight are of the next day", async () => {
      const { user } = setup();
      expect(await screen.findByText("+1: pasada la medianoche, el miércoles, 2 de enero")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "00:30, día siguiente" }));
      expect(
        await screen.findByText(
          "miércoles, 2 de enero a las 00:30, pasada la medianoche de la noche del martes, 1 de enero",
        ),
      ).toBeInTheDocument();
    });
  });
});
