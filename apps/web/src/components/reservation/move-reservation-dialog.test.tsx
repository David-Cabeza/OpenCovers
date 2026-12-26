import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Availability, Reservation, VenueConfig } from "@/lib/api";
import { longDate, shiftIso, todayIso } from "@/lib/date";
import { useUiStore } from "@/stores/ui-store";
import { fakeBooking } from "@/test/fake-booking";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";
import { MoveReservationDialog } from "./move-reservation-dialog";

const DAY = shiftIso(todayIso(), 3);
const OTHER_DAY = shiftIso(todayIso(), 4);
const READ = "/v1/venues/v1/reservations/r1";
const MODIFY = `${READ}/modify`;
const GRID = "/v1/venues/v1/availability";
const EXPLAIN = `${GRID}/explain`;

const BOOKING: Reservation = {
  id: "r1",
  venueId: "v1",
  date: DAY,
  time: "20:30",
  service: "dinner",
  partySize: 4,
  status: "booked",
  version: 3,
  bookedVia: "staff",
  guest: { name: "Ana", contact: "ana@example.com", consent: "unknown" },
  zone: "Sala",
  tables: ["t1"],
};

const TABLES = [
  { id: "t1", name: "Table 1", seats: 4, zone: "Sala" },
  { id: "t2", name: "Table 2", seats: 4, zone: "Terraza" },
];

/** The times of a day, free the ones named. */
const slots = (date: string, free: string[]): Availability => ({
  dinner: ["20:00", "20:30", "21:00", "21:30"].map((time) => ({ date, time, available: free.includes(time), type: "free" })),
});

const service = (openStart: string, openEnd: string) => ({
  "GET /v1/venues/v1/services": {
    body: { services: [{ name: "dinner", openStart, openEnd, days: [1, 2, 3, 4, 5, 6, 7] }] },
  },
});

const CLOCK = {
  tonight: todayIso(),
  dayChangeTime: "05:00",
  assumed: false,
  retry: () => {},
  readNow: () => ({ night: todayIso(), date: todayIso(), time: "12:00" }),
};

const queryOf = (req: RecordedRequest) => new URLSearchParams(req.path.split("?")[1]);

/** As the API answers: the booking's own time reads as free on its own day, and taken on another. */
const usual = (date: string) => slots(date, date === DAY ? ["20:00", "20:30", "21:30"] : ["20:00", "21:30"]);

/** As the API answers in another zone with no table left at the booking's own time. */
const ownTakenInZone = (date: string, zone: string | null) =>
  slots(date, zone === null ? ["20:00", "20:30", "21:30"] : ["20:00", "21:30"]);

/** `explain` for the booking's own time: free in its own zone, and in another one whatever `inZone` says. */
const explainOwn = (inZone: boolean) => ({
  [`GET ${EXPLAIN}`]: (req: RecordedRequest) => {
    const available = queryOf(req).get("zone") === null || inZone;
    const reasons = available ? [] : [{ code: "no_suitable_table", message: "x", details: {} }];
    return { body: { available, reasons, nearest: [] } };
  },
});

afterEach(() => {
  resetApiMocks();
  useUiStore.setState({ locale: "en" });
});

function dialog({
  booking = BOOKING,
  grid = usual,
  config = { notificationsEnabled: true },
  routes = {},
  clock = CLOCK,
}: {
  clock?: typeof CLOCK;
  booking?: Reservation;
  grid?: (date: string, zone: string | null) => Availability;
  config?: Partial<VenueConfig> | null;
  routes?: Parameters<typeof mockApi>[0];
} = {}) {
  const server = fakeBooking(booking);
  const api = mockApi({
    ...service("17:00", "23:00"),
    "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
    "GET /v1/venues/v1/config": config ? { body: config } : { status: 500, body: {} },
    [`GET ${GRID}`]: (req) => ({ body: { availability: grid(queryOf(req).get("date")!, queryOf(req).get("zone")) } }),
    ...server.routes,
    ...routes,
  });
  const onOpenChange = vi.fn();
  const onViewDay = vi.fn();
  renderWithApp(
    <MoveReservationDialog
      venueId="v1"
      reservation={booking}
      clock={clock}
      onOpenChange={onOpenChange}
      onViewDay={onViewDay}
    />,
  );
  const user = userEvent.setup();
  const time = (hhmm: string) => screen.findByRole("radio", { name: new RegExp(`^${hhmm}`) });
  const pick = async (hhmm: string) => user.click(await time(hhmm));
  const save = () => user.click(screen.getByRole("button", { name: /^(Move reservation|Mover reserva)$/ }));
  const setDate = (value: string) => fireEvent.change(screen.getByLabelText(/^(Date|Fecha)$/), { target: { value } });
  const setZone = async (name: string) => {
    await user.click(await screen.findByRole("combobox", { name: /^(Zone|Zona)$/ }));
    await user.click(await screen.findByRole("option", { name }));
  };
  const sent = () => api.calls("POST", MODIFY).map((r) => r.body);
  const gridCalls = () => api.calls("GET", GRID).map((r) => Object.fromEntries(queryOf(r)));
  return { server, api, onOpenChange, onViewDay, user, time, pick, save, setDate, setZone, sent, gridCalls };
}

const saveButton = () => screen.getByRole("button", { name: "Move reservation" });

describe("opening the move dialog", () => {
  it("says what is stored, focuses the date and asks once for the free times of this booking", async () => {
    const { time, gridCalls } = dialog();

    expect(await time("20:00")).toBeEnabled();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/at 20:30, party of 4 for Ana\./);
    expect(screen.getByLabelText("Date")).toHaveFocus();
    expect(screen.getByLabelText("Date")).toHaveValue(DAY);
    expect(screen.getByRole("checkbox", { name: "Email the guest" })).toBeChecked();
    expect(gridCalls()).toEqual([{ date: DAY, partySize: "4", reservationId: "r1" }]);
  });

  it("offers the free times, strikes the others and marks the booking's own time", async () => {
    const { time, pick } = dialog();

    expect(await time("21:00")).toBeDisabled();
    expect(await time("20:30")).toBeEnabled();
    expect(await time("20:30")).toBeChecked();
    expect(await time("20:30")).toHaveAccessibleName("20:30 current time");
    expect(screen.getByText("3 of 4 free")).toBeInTheDocument();

    await pick("21:00");
    expect(await time("21:00")).not.toBeChecked();
  });

  it("shows the current time first when the day's hours no longer offer it, as explain answers for it", async () => {
    const { time, api } = dialog({ booking: { ...BOOKING, time: "17:15" }, routes: explainOwn(true) });

    await time("20:00");
    expect(screen.getAllByRole("radio")[0]).toHaveAccessibleName("17:15 current time");
    expect(screen.getAllByRole("radio")[0]).toBeEnabled();
    expect(screen.getAllByRole("radio")[0]).toBeChecked();
    expect(api.calls("GET", EXPLAIN).map((r) => Object.fromEntries(queryOf(r)))).toEqual([
      { date: DAY, time: "17:15", partySize: "4", reservationId: "r1" },
    ]);
  });
});

describe("the booking's own time in another zone", () => {
  it("is struck when the grid says it is taken there, and comes back with its own zone", async () => {
    const { setZone, time, pick, api } = dialog({ grid: ownTakenInZone });
    await time("20:00");

    await setZone("Terraza");

    expect(await screen.findByText("There is no free table in that zone at 20:30. Pick another time or zone.")).toBeInTheDocument();
    expect(await time("20:30")).toBeDisabled();
    expect(await time("20:30")).not.toBeChecked();
    expect(await time("20:30")).toHaveAccessibleName("20:30 current time");
    expect(screen.getByText("2 of 4 free")).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    await setZone("Sala");
    await pick("20:30");
    expect(saveButton()).toBeEnabled();
    expect(api.writes()).toEqual([]);
  });

  it("says why when the zone leaves no time free, its own included", async () => {
    const { setZone, time } = dialog({
      grid: (date, zone) => slots(date, zone === null ? ["20:30"] : []),
      routes: {
        [`GET ${EXPLAIN}`]: {
          body: { available: false, reasons: [{ code: "party_size_too_large", message: "x", details: {} }], nearest: [] },
        },
      },
    });
    await time("20:30");

    await setZone("Terraza");

    expect(await screen.findByText("No time is left that day for this party.")).toBeInTheDocument();
    expect(await screen.findByText("The party is too large for that time.")).toBeInTheDocument();
    expect(await time("20:30")).toBeDisabled();
    expect(saveButton()).toBeDisabled();
  });

  const OFF_GRID: Reservation = { ...BOOKING, time: "17:15" };

  it("which the grid does not list, is sent with the zone alone when explain accepts it", async () => {
    const { setZone, time, save, sent, api } = dialog({ booking: OFF_GRID, routes: explainOwn(true) });
    await time("17:15");

    await setZone("Terraza");
    expect(await time("17:15")).toBeChecked();
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, zone: "Terraza" }]));
    expect(queryOf(api.calls("GET", EXPLAIN)[1]).get("zone")).toBe("Terraza");
  });

  it("which the grid does not list, is struck when explain refuses it", async () => {
    const { setZone, time } = dialog({ booking: OFF_GRID, routes: explainOwn(false) });
    await time("17:15");

    await setZone("Terraza");

    expect(await screen.findByText("There is no free table in that zone at 17:15. Pick another time or zone.")).toBeInTheDocument();
    expect(await time("17:15")).toBeDisabled();
    expect(await time("17:15")).not.toBeChecked();
    expect(saveButton()).toBeDisabled();
  });

  it("which the grid does not list, is asked about again after a refused save", async () => {
    let filled = false;
    const { setZone, time, save } = dialog({
      booking: OFF_GRID,
      routes: {
        [`GET ${EXPLAIN}`]: () => ({ body: { available: !filled, reasons: [], nearest: [] } }),
        [`POST ${MODIFY}`]: () => {
          filled = true;
          return { status: 409, body: { code: "no_suitable_table" } };
        },
      },
    });
    await time("17:15");
    await setZone("Terraza");
    await time("17:15");

    await save();

    expect(await screen.findByText("There is no free table in that zone at 17:15. Pick another time or zone.")).toBeInTheDocument();
    expect(await time("17:15")).toBeDisabled();
    expect(saveButton()).toBeDisabled();
  });

  it("which the grid does not list, is not offered while explain could not be read", async () => {
    let fail = true;
    const { user, time } = dialog({
      booking: OFF_GRID,
      routes: {
        [`GET ${EXPLAIN}`]: () => (fail ? { status: 500, body: {} } : { body: { available: true, reasons: [] } }),
      },
    });

    expect(await screen.findByText("Could not load the free times.")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await time("17:15")).toBeEnabled();
    expect(saveButton()).toBeEnabled();
  });
});

describe("what a move sends", () => {
  it("only the time", async () => {
    const { pick, save, sent, onOpenChange } = dialog();

    await pick("21:30");
    await save();

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sent()).toEqual([{ version: 3, time: "21:30" }]);
    expect(await screen.findByText("Reservation moved")).toBeInTheDocument();
    expect(screen.getByText(/at 21:30 · Table 1/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View that day" })).not.toBeInTheDocument();
  });

  it.each([
    ["en", "from Table 1 to Table 2"],
    ["es", "Cambia de mesa: de Table 1 a Table 2"],
  ] as const)("only the time, and says from which table to which when the engine gives another, in %s", async (locale, said) => {
    useUiStore.setState({ locale });
    const { user, time, save } = dialog({
      routes: { [`POST ${MODIFY}`]: { body: { ...BOOKING, time: "21:30", version: 4, tables: ["t2"] } } },
    });
    await user.click(await time("21:30"));
    await save();
    expect(await screen.findByText(new RegExp(said))).toHaveTextContent("21:30");
  });

  it.each([
    ["en", "from Mesa 1 (Sala) to Mesa 1 (Terraza)"],
    ["es", "de Mesa 1 (Sala) a Mesa 1 (Terraza)"],
  ] as const)("says the zones when both tables have one name, in %s", async (locale, said) => {
    useUiStore.setState({ locale });
    const { user, time, save } = dialog({
      routes: {
        "GET /v1/venues/v1/tables": { body: { tables: TABLES.map((x) => ({ ...x, name: "Mesa 1" })) } },
        [`POST ${MODIFY}`]: { body: { ...BOOKING, time: "21:30", version: 4, tables: ["t2"] } },
      },
    });
    await user.click(await time("21:30"));
    await save();
    expect(await screen.findByText((text) => text.includes(said))).toHaveTextContent("21:30");
  });

  it.each([
    ["en", "It is left without a table. It had Table 1"],
    ["es", "Se queda sin mesa. Tenía Table 1"],
  ] as const)("says that the booking is left without a table, in %s", async (locale, said) => {
    useUiStore.setState({ locale });
    const { user, time, save } = dialog({
      routes: { [`POST ${MODIFY}`]: { body: { ...BOOKING, time: "21:30", version: 4, tables: [] } } },
    });
    await user.click(await time("21:30"));
    await save();
    expect(await screen.findByText((text) => text.includes(said))).toHaveTextContent("21:30");
  });

  it("says no change when the same joined tables come back in another order", async () => {
    const booking = { ...BOOKING, tables: ["t1", "t2"] };
    const { user, time, save } = dialog({
      booking,
      routes: { [`POST ${MODIFY}`]: { body: { ...booking, time: "21:30", version: 4, tables: ["t2", "t1"] } } },
    });
    await user.click(await time("21:30"));
    await save();
    expect(await screen.findByText(/21:30 · Table 2, Table 1$/)).toBeInTheDocument();
  });

  it("says no change of table when the booking keeps its own", async () => {
    const { user, time, save } = dialog();
    await user.click(await time("21:30"));
    await save();
    expect(await screen.findByText(/21:30 · Table 1$/)).toBeInTheDocument();
  });

  it("only the date, keeping a time that is free that day, with a way to that day", async () => {
    const { setDate, time, save, sent, gridCalls, onViewDay } = dialog({
      grid: (date) => slots(date, ["20:30", "21:30"]),
    });
    await time("20:30");

    setDate(OTHER_DAY);
    await waitFor(() => expect(gridCalls()).toHaveLength(2));
    expect(await time("20:30")).toBeChecked();
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, date: OTHER_DAY }]));
    // `onOpenChange` is a stub here, so the dialog is still modal over the toast.
    fireEvent.click(await screen.findByRole("button", { name: "View that day", hidden: true }));
    expect(onViewDay).toHaveBeenCalledWith(OTHER_DAY);
  });

  it("only the zone, asking for the times of that zone, and never tells the guest", async () => {
    const { setZone, time, save, sent, gridCalls, user } = dialog();
    await time("20:00");
    await user.click(screen.getByRole("checkbox", { name: "Email the guest" }));

    await setZone("Terraza");
    await waitFor(() => expect(gridCalls()).toHaveLength(2));
    expect(gridCalls()[1]).toEqual({ date: DAY, partySize: "4", reservationId: "r1", zone: "Terraza" });

    const notify = screen.getByRole("checkbox", { name: "Email the guest" });
    expect(notify).toBeDisabled();
    expect(notify).toHaveAccessibleDescription("The guest is only told when the date or time changes.");
    await time("20:00");
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, zone: "Terraza" }]));
  });

  it("an empty zone parameter and body for no zone", async () => {
    const { setZone, time, save, sent, gridCalls } = dialog();
    await time("20:00");

    await setZone("No zone");
    await waitFor(() => expect(gridCalls()[1]).toMatchObject({ zone: "" }));
    await time("20:00");
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, zone: "" }]));
  });

  it("notifyGuest false only with the box unticked and a change of date or time", async () => {
    const { pick, save, sent, user } = dialog();

    await pick("21:30");
    await user.click(screen.getByRole("checkbox", { name: "Email the guest" }));
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, time: "21:30", notifyGuest: false }]));
  });

  it("nothing at all when nothing changed", async () => {
    const { time, save, api, onOpenChange } = dialog();
    await time("20:00");

    await save();

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(api.writes()).toEqual([]);
    expect(screen.queryByText("Reservation moved")).not.toBeInTheDocument();
  });
});

describe("changing the date", () => {
  it("clears a time that is not free that day, says so and cannot save until another is picked", async () => {
    const { setDate, time, pick } = dialog();
    await time("20:00");

    setDate(OTHER_DAY);

    expect(await screen.findByText("20:30 is not free that day. Pick another time.")).toBeInTheDocument();
    expect(await time("20:30")).toBeDisabled();
    expect(saveButton()).toBeDisabled();
    await pick("21:30");
    expect(saveButton()).toBeEnabled();
    expect(screen.queryByText(/is not free that day/)).not.toBeInTheDocument();
  });

  it("asks nothing for a past day and says why", async () => {
    const { setDate, time, gridCalls } = dialog();
    await time("20:00");

    setDate(shiftIso(todayIso(), -1));

    expect(await screen.findByText("You can't move a booking to a past day.")).toBeInTheDocument();
    expect(screen.getByLabelText("Date")).toBeInvalid();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(gridCalls()).toHaveLength(1);
  });

  it("does not call a booking's own past day a mistake", async () => {
    const past = shiftIso(todayIso(), -2);
    const { time } = dialog({ booking: { ...BOOKING, date: past }, grid: (date) => slots(date, ["20:30"]) });

    expect(await time("20:30")).toBeEnabled();
    expect(screen.queryByText("You can't move a booking to a past day.")).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });

  it("says why a day has no free time, from one explain request", async () => {
    const { setDate, time, api } = dialog({
      grid: (date) => slots(date, date === DAY ? ["20:00", "20:30"] : []),
      routes: {
        [`GET ${EXPLAIN}`]: { body: { reasons: [{ code: "date_blocked", message: "x", details: {} }], nearest: [] } },
      },
    });
    await time("20:00");

    setDate(OTHER_DAY);

    expect(await screen.findByText("No time is left that day for this party.")).toBeInTheDocument();
    expect(await screen.findByText("This venue takes no bookings on that date.")).toBeInTheDocument();
    // There is no other time to pick that day, so nothing asks for one.
    expect(screen.queryByText(/Pick another time/)).not.toBeInTheDocument();
    expect(api.calls("GET", EXPLAIN).map((r) => Object.fromEntries(queryOf(r)))).toEqual([
      { date: OTHER_DAY, time: "20:30", partySize: "4", reservationId: "r1" },
    ]);
  });

  it("offers a retry when the free times could not be read", async () => {
    let fail = true;
    const { time, user } = dialog({
      routes: {
        [`GET ${GRID}`]: () =>
          fail ? { status: 500, body: {} } : { body: { availability: slots(DAY, ["20:00"]) } },
      },
    });

    expect(await screen.findByText("Could not load the free times.")).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await time("20:00")).toBeEnabled();
  });
});

describe("the guest email box", () => {
  it.each([
    ["a booking with no email", { guest: { name: "Ana", contact: "600 000 000" } }, true, "This booking has no email, so no notice is sent."],
    ["a venue with guest email off", {}, false, "The venue has guest email turned off."],
  ])("is replaced by a sentence for %s", async (_name, change, enabled, sentence) => {
    const { time } = dialog({ booking: { ...BOOKING, ...change }, config: { notificationsEnabled: enabled } });
    await time("20:00");

    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("stays when the config could not be read", async () => {
    const { time } = dialog({ config: null });
    await time("20:00");

    expect(screen.getByRole("checkbox", { name: "Email the guest" })).toBeInTheDocument();
  });
});

describe("a refused move", () => {
  const refused = (code: string, status = 409) => ({ [`POST ${MODIFY}`]: { status, body: { code } } });

  const ROWS: [string, "en" | "es", string][] = [
    ["no_suitable_table", "en", "Not moved: that time is no longer free. Pick another one."],
    ["no_suitable_table", "es", "No se ha movido: esa hora ya no está libre. Elige otra."],
    ["slot_taken", "en", "Not moved: that time is no longer free. Pick another one."],
    ["slot_taken", "es", "No se ha movido: esa hora ya no está libre. Elige otra."],
    ["outside_hours", "en", "That time is outside the venue's opening hours."],
    ["outside_hours", "es", "Esa hora queda fuera del horario del local."],
    ["lead_time_violation", "en", "That time is too soon. Pick a later time."],
    ["lead_time_violation", "es", "Esa hora es demasiado pronto. Elige una hora posterior."],
    ["beyond_booking_horizon", "en", "That date is further ahead than this venue takes bookings."],
    ["beyond_booking_horizon", "es", "Esa fecha queda más allá de lo que este local admite reservar."],
    ["date_blocked", "en", "This venue takes no bookings on that date."],
    ["date_blocked", "es", "Este local no admite reservas en esa fecha."],
    ["party_size_too_small", "en", "The party is too small for that time."],
    ["party_size_too_small", "es", "El grupo es demasiado pequeño para esa hora."],
    ["guest_booking_limit", "en", "This guest already has the most bookings allowed on that date."],
    ["guest_booking_limit", "es", "Este cliente ya tiene el máximo de reservas que se permite ese día."],
  ];

  it.each(ROWS)("%s in %s says so next to the buttons and stays open", async (code, locale, text) => {
    useUiStore.setState({ locale });
    const { pick, save, onOpenChange, gridCalls } = dialog({ routes: refused(code) });

    await pick("21:30");
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(onOpenChange).not.toHaveBeenCalled();
    await waitFor(() => expect(gridCalls()).toHaveLength(2));
  });

  it("clears the chosen time when it is no longer free", async () => {
    const { pick, time, save } = dialog({ routes: refused("slot_taken") });

    await pick("21:30");
    await save();
    await screen.findByRole("alert");

    expect(await time("21:30")).not.toBeChecked();
    expect(saveButton()).toBeDisabled();
  });

  it.each([
    ["en", "Not moved: the party does not fit in that zone.", /^Zone$/],
    ["es", "No se ha movido: el grupo no cabe en esa zona.", /^Zona$/],
  ] as const)("a party too large for the chosen zone, in %s, sends the focus to the zone", async (locale, text, label) => {
    useUiStore.setState({ locale });
    const { setZone, time, save, onOpenChange } = dialog({ routes: refused("party_size_too_large") });
    await time("20:00");

    await setZone("Terraza");
    await time("20:00");
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByRole("combobox", { name: label })).toHaveFocus();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it.each([
    ["venue_busy", 503, "en", "Another change is still being saved, so this one was not. Try again in a moment."],
    ["venue_busy", 503, "es", "Hay otro cambio guardándose, así que este no se ha guardado. Inténtalo de nuevo en un momento."],
    ["error", 500, "en", "Could not move the reservation."],
    ["error", 500, "es", "No se pudo mover la reserva."],
  ] as const)("%s (%i) in %s is a toast", async (code, status, locale, text) => {
    useUiStore.setState({ locale });
    const { pick, save, onOpenChange } = dialog({ routes: refused(code, status) });

    await pick("21:30");
    await save();

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it.each([
    ["en", "Not saved: this booking changed while you had it open. Check it and save again."],
    ["es", "No se ha guardado: esta reserva ha cambiado mientras la tenías abierta. Revísala y vuelve a guardar."],
  ] as const)("a booking changed meanwhile, in %s, then saves with the new version", async (locale, text) => {
    useUiStore.setState({ locale });
    const { server, pick, time, save, sent, onOpenChange } = dialog();
    await pick("21:30");
    server.change({ tables: ["t2"] });

    await save();
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(await time("21:30")).toBeChecked();
    await save();

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sent()).toEqual([
      { version: 3, time: "21:30" },
      { version: 4, time: "21:30" },
    ]);
  });

  it("gives the fields nobody touched what is stored now", async () => {
    const { server, setZone, time, save, sent } = dialog({
      grid: (date) => slots(date, ["20:00", "20:30", "21:30"]),
    });
    await time("20:00");
    await setZone("Terraza");
    await time("20:00");
    server.change({ time: "21:30" });

    await save();
    await screen.findByRole("alert");
    expect(await time("21:30")).toBeChecked();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/at 21:30/);
    await save();

    await waitFor(() => expect(sent()[1]).toEqual({ version: 4, zone: "Terraza" }));
  });

  it("invalid_transition reads the booking again, says its status and cannot save", async () => {
    const { server, pick, save } = dialog({ routes: refused("invalid_transition") });
    await pick("21:30");
    server.change({ status: "cancelled" });

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent("Its status is now: Cancelled.");
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it.each([
    ["en", "Not saved: this booking no longer exists.", "Move reservation"],
    ["es", "No se ha guardado: esta reserva ya no existe.", "Mover reserva"],
  ] as const)("a booking that is gone, in %s", async (locale, text, button) => {
    useUiStore.setState({ locale });
    const { pick, save } = dialog({ routes: refused("reservation_not_found", 404) });

    await pick("21:30");
    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByRole("button", { name: button })).toBeDisabled();
  });

  it.each([
    ["invalid_transition", "This can no longer be saved."],
    ["reservation_not_found", "Not saved: this booking no longer exists."],
  ])("says so when the read of the free times answers %s, reading the booking once", async (code, text) => {
    const server = fakeBooking({ ...BOOKING, status: "cancelled" });
    const { api } = dialog({
      routes: {
        [`GET ${GRID}`]: { status: 409, body: { code } },
        [`GET ${READ}`]:
          code === "reservation_not_found" ? { status: 404, body: { code } } : server.routes[`GET ${READ}`],
      },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByText("Could not load the free times.")).not.toBeInTheDocument();
    expect(api.calls("GET", READ)).toHaveLength(1);
  });
});

describe("health data", () => {
  const dietary = { allergens: ["peanuts"], diets: ["vegan"], note: "carries an EpiPen" } as unknown as Reservation["dietary"];

  it("never appears in the dialog or its toasts", async () => {
    const { pick, save, onOpenChange } = dialog({ booking: { ...BOOKING, dietary } });

    await pick("21:30");
    expect(document.body.textContent).not.toMatch(/EpiPen|peanut|vegan/i);
    await save();

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    await screen.findByText("Reservation moved");
    expect(document.body.textContent).not.toMatch(/EpiPen|peanut|vegan/i);
    expect(window.location.href).not.toMatch(/EpiPen|peanut|vegan/i);
    expect(JSON.stringify(window.localStorage)).not.toMatch(/EpiPen|peanut|vegan/i);
  });
});

describe("the zone field", () => {
  it("is not there in a venue with no zones", async () => {
    const { time } = dialog({
      booking: { ...BOOKING, zone: "" },
      routes: { "GET /v1/venues/v1/tables": { body: { tables: [{ id: "t1", name: "Table 1", seats: 4, zone: "" }] } } },
    });
    await time("20:00");

    expect(screen.queryByRole("combobox", { name: "Zone" })).not.toBeInTheDocument();
  });

  it("keeps the stored zone that no table has any more", async () => {
    const { time, user } = dialog({ booking: { ...BOOKING, zone: "Patio" } });
    await time("20:00");

    await user.click(screen.getByRole("combobox", { name: "Zone" }));
    const options = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["No zone", "Sala", "Terraza", "Patio"]);
  });
});

describe("a service whose name has spaces", () => {
  it("still names its group of times", async () => {
    const { time } = dialog({ grid: (date) => ({ "all day long": slots(date, ["20:00", "20:30"]).dinner }) });
    await time("20:00");

    expect(screen.getByRole("group", { name: /^all day long ?2 of 4 free$/ })).toBeInTheDocument();
  });
});

describe("a time that two services list", () => {
  /** 20:30, the booking's own time, and 21:30 are in both. */
  const overlapping = (date: string): Availability => {
    const { dinner } = usual(date);
    return { dinner, late: dinner.filter((s) => s.time === "20:30" || s.time === "21:30") };
  };
  const listed = async (service: string, name: string) =>
    within(await screen.findByRole("group", { name: new RegExp(`^${service}`) })).getByRole("radio", { name });

  it.each([
    ["dinner", "late"],
    ["late", "dinner"],
  ])("opens checked under the booking's own service, %s", async (own, other) => {
    dialog({ booking: { ...BOOKING, service: own }, grid: overlapping });

    expect(await listed(own, "20:30 current time")).toBeChecked();
    expect(await listed(other, "20:30 current time")).not.toBeChecked();
  });

  it("stays checked where it was picked, and is sent as that time", async () => {
    const { user, save, sent } = dialog({ grid: overlapping });

    await user.click(await listed("dinner", "21:30"));
    expect(await listed("dinner", "21:30")).toBeChecked();
    expect(await listed("late", "21:30")).not.toBeChecked();
    await user.click(await listed("late", "21:30"));
    expect(await listed("late", "21:30")).toBeChecked();
    expect(await listed("dinner", "21:30")).not.toBeChecked();
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, time: "21:30" }]));
  });

  it("stays checked under another service when the day asked no longer lists it where it was picked", async () => {
    const { user, setDate } = dialog({
      grid: (date) => (date === DAY ? overlapping(date) : slots(date, ["21:30"])),
    });
    await user.click(await listed("late", "21:30"));

    setDate(OTHER_DAY);

    await waitFor(() => expect(screen.queryByRole("group", { name: /^late/ })).not.toBeInTheDocument());
    expect(await listed("dinner", "21:30")).toBeChecked();
  });
});

describe("a service that crosses midnight", () => {
  const night = (date: string, free = ["23:30", "00:30"]): Availability => ({
    dinner: ["23:30", "00:30"].map((time) => ({
      date: time === "00:30" ? shiftIso(date, 1) : date,
      time,
      available: free.includes(time),
      type: "free",
    })),
  });
  /** Booked at 00:30 of the night of `DAY`, so on the next calendar date. */
  const LATE: Reservation = { ...BOOKING, date: OTHER_DAY, serviceDate: DAY, time: "00:30" };
  const NEW_NIGHT = shiftIso(DAY, 5);
  const open = (options: Parameters<typeof dialog>[0] = {}) =>
    dialog({ grid: (date) => night(date), ...options, routes: { ...service("19:00", "01:00"), ...options.routes } });
  const radio = (name: string) => screen.findByRole("radio", { name });

  it("sends a time after midnight with the next day's date, and says it is the next day", async () => {
    const { save, sent, user, time } = open({ booking: { ...BOOKING, time: "23:30" } });
    await time("23:30");

    await user.click(await radio("00:30, next day"));
    expect(
      screen.getByText(`${longDate(DAY)}. The chosen time is after midnight, on ${longDate(OTHER_DAY)}.`),
    ).toBeInTheDocument();
    expect(screen.getByText(`+1: after midnight, on ${longDate(OTHER_DAY)}`)).toBeInTheDocument();
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, date: OTHER_DAY, time: "00:30" }]));
  });

  it("shows a booking after midnight on the night it belongs to, and writes nothing when left as it is", async () => {
    const { save, api, gridCalls, onOpenChange } = open({ booking: LATE });

    expect(await radio("00:30, next day current time")).toBeChecked();
    expect(screen.getByLabelText("Date")).toHaveValue(DAY);
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(new RegExp(`${longDate(OTHER_DAY)} at 00:30`));
    expect(gridCalls()).toEqual([{ date: DAY, partySize: "4", reservationId: "r1" }]);
    await save();

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(api.writes()).toEqual([]);
  });

  it("strikes the booking's own time on its night when the grid says it is taken", async () => {
    open({ booking: LATE, grid: (date) => night(date, ["23:30"]) });

    expect(await screen.findByText("00:30 is not free that day. Pick another time.")).toBeInTheDocument();
    expect(await radio("00:30, next day current time")).toBeDisabled();
  });

  it("moves it to another night on that night's next day", async () => {
    const { setDate, save, sent } = open({ booking: LATE });
    await radio("00:30, next day current time");

    setDate(NEW_NIGHT);
    // The same clock time of another night is not the current time.
    expect(await radio("00:30, next day")).toBeChecked();
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, date: shiftIso(NEW_NIGHT, 1) }]));
  });

  it("keeps a booking moved across midnight on its night, with no way to another day to offer", async () => {
    const { save, sent, user, time } = open({ booking: { ...BOOKING, serviceDate: DAY, time: "23:30" } });
    await time("23:30");
    await user.click(await radio("00:30, next day"));

    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, date: OTHER_DAY, time: "00:30" }]));
    expect(await screen.findByText("Reservation moved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View that day" })).not.toBeInTheDocument();
  });

  it("moves it before midnight of the same night", async () => {
    const { save, sent, pick } = open({ booking: LATE });

    await pick("23:30");
    await save();

    await waitFor(() => expect(sent()).toEqual([{ version: 3, date: DAY, time: "23:30" }]));
  });

  it("drops a time after midnight that another night does not have free", async () => {
    const { setDate } = open({ booking: LATE, grid: (date) => night(date, date === DAY ? undefined : ["23:30"]) });
    await radio("00:30, next day current time");

    setDate(NEW_NIGHT);

    expect(await screen.findByText("00:30 is not free that day. Pick another time.")).toBeInTheDocument();
    expect(await radio("00:30, next day")).toBeDisabled();
    expect(saveButton()).toBeDisabled();
  });

  it("explains a night with no free time at the booking's own time of that night", async () => {
    const { setDate, api } = open({
      booking: LATE,
      grid: (date) => night(date, date === DAY ? ["23:30", "00:30"] : []),
      routes: { [`GET ${EXPLAIN}`]: { body: { reasons: [], nearest: [] } } },
    });
    await radio("00:30, next day current time");

    setDate(NEW_NIGHT);

    await waitFor(() => expect(api.calls("GET", EXPLAIN)).toHaveLength(1));
    expect(queryOf(api.calls("GET", EXPLAIN)[0]).get("date")).toBe(shiftIso(NEW_NIGHT, 1));
  });
});

describe("a booking changed meanwhile, after the date was changed", () => {
  it("keeps the time the staff had on screen, not the new stored one", async () => {
    const { server, setDate, time, save, sent } = dialog({
      grid: (date) => slots(date, ["20:00", "20:30", "21:00", "21:30"]),
    });
    await time("20:30");
    setDate(OTHER_DAY);
    await waitFor(async () => expect(await time("20:30")).toBeChecked());
    server.change({ time: "21:00" });

    await save();
    await screen.findByRole("alert");
    expect(await time("20:30")).toBeChecked();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await save();

    await waitFor(() => expect(sent()[1]).toEqual({ version: 4, date: OTHER_DAY, time: "20:30" }));
  });
});

describe("a refusal that arrives after another booking was opened", () => {
  it.each([
    ["slot_taken", 409, "Not moved: that time is no longer free. Pick another one."],
    ["outside_hours", 409, "That time is outside the venue's opening hours."],
    ["party_size_too_large", 409, "Not moved: the party does not fit in that zone."],
    ["reservation_not_found", 404, "Not saved: this booking no longer exists."],
    ["reservation_changed", 409, "Not saved: this booking changed while you had it open."],
    ["invalid_transition", 409, "Not saved: this booking changed while you had it open."],
    ["error", 500, "Could not move the reservation."],
  ])("%s is a toast and leaves that dialog alone", async (code, status, text) => {
    const other: Reservation = { ...BOOKING, id: "r2", guest: { name: "Bea", contact: "bea@example.com" } };
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const api = mockApi({
      ...service("17:00", "23:00"),
      "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
      "GET /v1/venues/v1/config": { body: { notificationsEnabled: true } },
      [`GET ${GRID}`]: { body: { availability: usual(DAY) } },
      [`POST ${MODIFY}`]: { status, body: { code } },
    });
    const answered = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (init?.method === "POST") await held;
      return answered(input, init);
    });
    let show!: (reservation: Reservation | null) => void;
    function Host() {
      const [reservation, setReservation] = useState<Reservation | null>(BOOKING);
      show = setReservation;
      return (
        <MoveReservationDialog
          venueId="v1"
          reservation={reservation}
          clock={CLOCK}
          onOpenChange={(isOpen) => !isOpen && setReservation(null)}
          onViewDay={() => {}}
        />
      );
    }
    renderWithApp(<Host />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "21:30" }));
    await user.click(screen.getByRole("button", { name: "Move reservation" }));
    act(() => show(null));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    act(() => show(other));
    await user.click(await screen.findByRole("radio", { name: "20:00" }));
    const reads = api.calls("GET", GRID).length;

    await act(async () => answer());

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "20:00" })).toBeChecked();
    expect(saveButton()).toBeEnabled();
    expect(api.calls("GET", GRID)).toHaveLength(reads);
  });
});

describe("a refused change of zone alone", () => {
  it.each([
    ["no_suitable_table", "en", "Not moved: there is no free table in that zone.", /^Zone$/],
    ["no_suitable_table", "es", "No se ha movido: no hay ninguna mesa libre en esa zona.", /^Zona$/],
    ["slot_taken", "en", "Not moved: there is no free table in that zone.", /^Zone$/],
  ] as const)("%s in %s is about the zone, and the time stays", async (code, locale, text, label) => {
    useUiStore.setState({ locale });
    const { setZone, time, save } = dialog({ routes: { [`POST ${MODIFY}`]: { status: 409, body: { code } } } });
    await time("20:00");
    await setZone("Terraza");
    await time("20:00");

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(await time("20:30")).toBeChecked();
    expect(screen.getByRole("combobox", { name: label })).toHaveFocus();
  });

  it("reads the times again, and strikes the booking's own time if the zone filled meanwhile", async () => {
    let filled = false;
    const { setZone, time, save, user } = dialog({
      routes: {
        [`GET ${GRID}`]: (req) => ({
          body: { availability: filled ? ownTakenInZone(DAY, queryOf(req).get("zone")) : usual(DAY) },
        }),
        [`POST ${MODIFY}`]: () => {
          filled = true;
          return { status: 409, body: { code: "no_suitable_table" } };
        },
      },
    });
    await time("20:00");
    await setZone("Terraza");
    await time("20:00");

    await save();

    expect(await screen.findByRole("alert")).toHaveTextContent("Not moved: there is no free table in that zone.");
    expect(await screen.findByText("There is no free table in that zone at 20:30. Pick another time or zone.")).toBeInTheDocument();
    expect(await time("20:30")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Zone" })).toHaveFocus();
    expect(saveButton()).toBeDisabled();
    await user.click(await time("20:00"));
    expect(saveButton()).toBeEnabled();
  });
});

describe("the copy", () => {
  it("says email in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    const { time } = dialog();
    await time("20:00");

    expect(screen.getByRole("checkbox", { name: "Avisar al cliente por email" })).toBeInTheDocument();
  });

  it("adds no line about chosen tables under a day with no free time", async () => {
    const { setDate, time, api } = dialog({
      grid: (date) => slots(date, date === DAY ? ["20:00", "20:30"] : []),
      routes: {
        [`GET ${EXPLAIN}`]: { body: { reasons: [{ code: "no_suitable_table", message: "x", details: {} }], nearest: [] } },
      },
    });
    await time("20:00");

    setDate(OTHER_DAY);

    expect(await screen.findByText("No time is left that day for this party.")).toBeInTheDocument();
    await waitFor(() => expect(api.calls("GET", EXPLAIN)).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(/Those tables/)).not.toBeInTheDocument();
  });
});

describe("the dialog's announcements", () => {
  it("has its live region on the page, and not hidden, before there is anything to say", async () => {
    const { time } = dialog();
    await time("20:00");

    const regions = screen.getByRole("dialog").querySelectorAll("[aria-live=polite]");
    expect(regions.length).toBeGreaterThan(0);
    for (const region of regions) expect(region.getAttribute("class")).not.toMatch(/empty:hidden/);
  });
});

describe("while the day change cannot be read", () => {
  it("moves nothing, says why and offers to read it again", async () => {
    const retry = vi.fn();
    const { time, pick, sent, user } = dialog({ clock: { ...CLOCK, assumed: true, retry } });
    await time("21:00");
    await pick("21:00");

    expect(screen.getByRole("alert")).toHaveTextContent("Could not read when your day changes");
    expect(saveButton()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Read it again" }));

    expect(retry).toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });
});
