import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";
import { NewReservationDialog } from "./new-reservation-dialog";
import { WalkInDialog } from "./walk-in-dialog";

const TABLES = [
  { id: "t1", name: "Table 1", seats: 2, zone: "main", shape: "round", posX: 0, posY: 0, rotation: 0 },
  { id: "t2", name: "Table 2", seats: 4, zone: "main", shape: "round", posX: 0, posY: 0, rotation: 0 },
];

type Answer = "lost" | "saved" | { status: number; code: string };

/** An engine that keeps one booking for each key, as the real one does, and whose answers can get lost on the way. */
function engine(path: string, answers: Answer[]) {
  const booked = new Map<string, Record<string, unknown>>();
  const agenda: unknown[] = [];
  const api = mockApi({
    "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
    "GET /v1/venues/v1/agenda": () => ({ body: { reservations: agenda } }),
    [`POST ${path}`]: ({ headers, body }: RecordedRequest) => {
      const answer = answers.shift() ?? "saved";
      if (typeof answer === "object") return { status: answer.status, body: { code: answer.code } };
      const key = headers["Idempotency-Key"];
      const sent = body as { tables?: string[] };
      if (!booked.has(key)) {
        booked.set(key, { id: `r${booked.size + 1}`, status: "booked", tables: sent.tables ?? ["t1"], sent });
      }
      if (answer === "lost") throw new TypeError("Failed to fetch");
      return { body: booked.get(key) };
    },
  });
  return { api, booked, agenda, keys: () => api.calls("POST", path).map((r) => r.headers["Idempotency-Key"]) };
}

const DIALOGS = [
  {
    what: "new reservation",
    path: "/v1/venues/v1/reservations",
    button: "Create reservation",
    unsure: /We do not know if the reservation was saved.*Look in the agenda/,
    failed: "Could not create the reservation.",
    done: "Reservation created",
    Dialog: ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => (
      <NewReservationDialog
        venueId="v1"
        dayChangeTime="05:00"
        night="2026-11-20"
        date="2026-11-20"
        time="20:30"
        partySize={2}
        open={open}
        onOpenChange={onOpenChange}
      />
    ),
  },
  {
    what: "walk-in",
    path: "/v1/venues/v1/reservations/walk-in",
    button: "Seat guest",
    unsure: /We do not know if the guest was seated.*Look in the agenda/,
    failed: "Could not seat the guest.",
    done: "Guest seated",
    Dialog: ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => (
      <WalkInDialog venueId="v1" open={open} onOpenChange={onOpenChange} />
    ),
  },
];

describe.each(DIALOGS)("$what, when the answer gets lost", ({ path, button, unsure, failed, done, Dialog }) => {
  afterEach(resetApiMocks);

  function setup(...answers: Answer[]) {
    const server = engine(path, answers);
    function Screen() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <Dialog open={open} onOpenChange={setOpen} />
        </>
      );
    }
    renderWithApp(<Screen />);
    const user = userEvent.setup();
    return { ...server, user, press: () => user.click(screen.getByRole("button", { name: button })) };
  }

  it("sends the same key on the second press, so one booking exists", async () => {
    const { user, press, keys, booked } = setup("lost");
    await user.type(screen.getByLabelText("Guest name"), "Jane Doe");
    await press();
    expect(await screen.findByText(unsure)).toBeInTheDocument();
    expect(screen.queryByText(failed)).not.toBeInTheDocument();
    await press();

    expect(await screen.findByText(done)).toBeInTheDocument();
    expect(keys()).toHaveLength(2);
    expect(keys()[1]).toBe(keys()[0]);
    expect(booked.size).toBe(1);
    await waitFor(() => expect(screen.queryByText(unsure)).not.toBeInTheDocument());
  });

  it("books what changed under a new key, and what was sent first under its own", async () => {
    const { user, press, keys, booked } = setup("lost", { status: 409, code: "guest_booking_limit" });
    const name = screen.getByLabelText("Guest name");
    await user.type(name, "Jane");
    await press();
    await screen.findByText(unsure);
    await user.type(name, " Doe");
    await press();
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).not.toBe(keys()[0]);
    // The refusal was of the second booking. The first is still in doubt.
    expect(screen.getByText(unsure)).toBeInTheDocument();

    await user.clear(name);
    await user.type(name, "Jane");
    await press();
    await screen.findByText(done);
    expect(keys()[2]).toBe(keys()[0]);
    expect(booked.size).toBe(1);
  });

  it("sends one key for two presses before anything comes back", async () => {
    const { keys, booked } = setup();
    const form = screen.getByRole("button", { name: button }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
    expect(booked.size).toBe(1);
  });

  it("starts another booking when the dialog is closed and opened again, with the warning still shown", async () => {
    const { user, press, keys, booked } = setup("lost");
    await press();
    await screen.findByText(unsure);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(unsure)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open" }));
    await press();

    await screen.findByText(done);
    expect(keys()[1]).not.toBe(keys()[0]);
    expect(booked.size).toBe(2);
    expect(screen.getByText(unsure)).toBeInTheDocument();
  });

  it.each([
    ["transient", 500],
    ["error", 502],
  ])("does not say it failed on a %s answer, which may come after the booking was saved", async (code, status) => {
    const { press } = setup({ status, code });
    await press();
    expect(await screen.findByText(unsure)).toBeInTheDocument();
  });

  it.each([
    ["venue_busy", 503, /so this one was not/],
    ["guest_booking_limit", 409, /./],
    ["never_heard_of_it", 409, new RegExp(failed)],
  ])("gives the reason of a refusal that did arrive: %s", async (code, status, text) => {
    const { press } = setup({ status, code });
    await press();
    await waitFor(() => expect(document.querySelector("[data-sonner-toast]")).toHaveTextContent(text));
    expect(screen.queryByText(unsure)).not.toBeInTheDocument();
  });

  it("takes the warning away when the same booking is refused, because then it was not saved", async () => {
    const { press, keys } = setup({ status: 502, code: "error" }, { status: 409, code: "guest_booking_limit" });
    await press();
    await screen.findByText(unsure);
    await press();
    expect(await screen.findByText("This guest already has the most bookings allowed on that date.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(unsure)).not.toBeInTheDocument());
    expect(keys()[1]).toBe(keys()[0]);
  });

  it("keeps the key when the second press is turned away before the engine reads it", async () => {
    const { press, keys, booked } = setup("lost", { status: 429, code: "rate_limited" });
    await press();
    await screen.findByText(unsure);
    await press();
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(screen.getByText(unsure)).toBeInTheDocument();
    await press();
    await screen.findByText(done);
    expect(new Set(keys()).size).toBe(1);
    expect(booked.size).toBe(1);
  });

  it("does not call done a booking that somebody cancelled in between, and books on the next press", async () => {
    const { press, keys, booked } = setup("lost");
    await press();
    await screen.findByText(unsure);
    booked.get(keys()[0])!.status = "cancelled";
    await press();
    expect(await screen.findByText(/saved and then cancelled/)).toBeInTheDocument();
    expect(screen.queryByText(done)).not.toBeInTheDocument();
    await press();
    await screen.findByText(done);
    expect(keys()[2]).not.toBe(keys()[0]);
  });
});

describe("NewReservationDialog, when the lost booking shows up behind it", () => {
  afterEach(resetApiMocks);
  const path = "/v1/venues/v1/reservations";
  const saved = {
    id: "r1", venueId: "v1", date: "2026-11-20", time: "20:30", service: "dinner", partySize: 2, status: "booked",
    version: 1, bookedVia: "staff", guest: { name: "Jane Doe" }, tables: ["t1"],
  };

  it("keeps the chosen table, now taken by that booking, so the next press repeats it", async () => {
    const { agenda, keys, api } = engine(path, ["lost"]);
    const user = userEvent.setup();
    renderWithApp(
      <NewReservationDialog
        venueId="v1" dayChangeTime="05:00" night="2026-11-20" date="2026-11-20" time="20:30" partySize={2} open
        onOpenChange={() => {}}
      />,
    );
    await user.click(await screen.findByRole("radio", { name: "Choose table" }));
    await user.click(screen.getByRole("button", { name: "Table 1 · 2" }));
    agenda.push(saved);
    await user.click(screen.getByRole("button", { name: "Create reservation" }));

    const table = (await screen.findByText("Busy · Jane Doe")).closest("button")!;
    expect(table).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
    expect(api.calls("POST", path)[1].body).toEqual(api.calls("POST", path)[0].body);
    // It can still be taken off, to book another table.
    await user.click(table);
    expect(table).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the time it sent when the first free one, its default, moves on", async () => {
    const { keys, api } = engine(path, ["lost"]);
    const user = userEvent.setup();
    function Screen() {
      const [time, setTime] = useState("20:30");
      return (
        <>
          <NewReservationDialog
            venueId="v1" dayChangeTime="05:00" night="2026-11-20" time={time} partySize={2} open timeEditable
            onOpenChange={() => {}}
          />
          <span data-testid="later" onClick={() => setTime("21:00")} />
        </>
      );
    }
    renderWithApp(<Screen />);
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    await waitFor(() => expect(keys()).toHaveLength(1));
    fireEvent.click(screen.getByTestId("later"));
    expect(within(screen.getByRole("dialog")).getByLabelText("Time")).toHaveValue("20:30");
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
    expect(api.calls("POST", path)[1].body).toMatchObject({ time: "20:30" });
  });
});

describe("a lost answer, in Spanish", () => {
  beforeEach(() => useUiStore.setState({ locale: "es" }));
  afterEach(() => {
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
  });

  it.each([
    ["/v1/venues/v1/reservations", 0, "Crear reserva", /No sabemos si la reserva se ha guardado.*Mira la agenda/],
    ["/v1/venues/v1/reservations/walk-in", 1, "Sentar cliente", /No sabemos si el cliente ha quedado sentado.*Mira la agenda/],
  ])("says it is not known whether %s was saved", async (path, index, button, text) => {
    engine(path as string, ["lost"]);
    const { Dialog } = DIALOGS[index as number];
    renderWithApp(<Dialog open onOpenChange={() => {}} />);
    await userEvent.setup().click(screen.getByRole("button", { name: button as string }));
    expect(await screen.findByText(text as RegExp)).toBeInTheDocument();
  });
});
