import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import { leaveBookingWrites, LOOK_MS } from "@/hooks/use-booking-write";
import { SLOW_MS } from "@/hooks/use-keyed-write";
import type { FloorTable, Reservation } from "@/lib/api";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";
import { ServiceView } from "./service-view";

const table = (id: string, name: string, over: Partial<FloorTable> = {}): FloorTable => ({
  id, name, seats: 2, zone: "", shape: "round", posX: 0, posY: 0, rotation: 0, occupied: false, ...over,
});

const booking = (id: string, over: Partial<Reservation> = {}): Reservation => ({
  id, venueId: "v1", date: "2030-01-01", time: "21:00", service: "dinner", partySize: 2, status: "booked", version: 1,
  bookedVia: "staff", guest: { name: "Ana Ruiz" }, tables: ["t2"], ...over,
} as Reservation);

/** The server, and the wifi between it and the tablet. */
function setup(over: Partial<Reservation> = {}) {
  const ana = booking("r1", over);
  const bo = booking("r2", { guest: { name: "Bo" }, status: "seated", tables: ["t1"] });
  const server = {
    ana,
    bo,
    floor: [table("t1", "Table 1", { occupied: true, reservationId: "r2", guestName: "Bo", partySize: 2 }), table("t2", "Table 2", { posX: 200 }), table("t3", "Table 3", { posX: 400 })],
  };
  let up = true;
  let loseAnswer = false;
  const online = <T,>(answer: T): T => {
    if (!up) throw new TypeError("Failed to fetch");
    return answer;
  };
  const saved = new Set<string>();
  const write = (change: (body: Record<string, unknown>) => Partial<Reservation>, of = ana) => (req: RecordedRequest) => {
    online(null);
    const key = req.headers["Idempotency-Key"];
    if (saved.has(key)) return { body: { ...of } };
    saved.add(key);
    Object.assign(of, change(req.body as Record<string, unknown>), { version: of.version + 1 });
    if (loseAnswer) {
      loseAnswer = false;
      throw new TypeError("Failed to fetch");
    }
    return { body: { ...of } };
  };
  const api = mockApi({
    "GET /v1/venues/v1/agenda": () => online({ body: { reservations: [{ ...server.ana }, { ...server.bo }] } }),
    "GET /v1/venues/v1/floor": () => online({ body: { tables: server.floor } }),
    "GET /v1/venues/v1/floor-items": () => online({ body: { items: [] } }),
    "GET /v1/venues/v1/tables": () => online({ body: { tables: server.floor } }),
    "GET /v1/venues/v1/reservations/r1": () => online({ body: { ...server.ana } }),
    "POST /v1/venues/v1/reservations/r2/status": write((body) => ({ status: body.status as string }), bo),
    "POST /v1/venues/v1/reservations/r1/status": write((body) => ({ status: body.status as string, undoTo: "booked" })),
    "POST /v1/venues/v1/reservations/r1/status/undo": write(() => ({ status: "booked", undoTo: null })),
    "POST /v1/venues/v1/reservations/r1/modify": write(({ version, ...body }) => body as Partial<Reservation>),
    "POST /v1/venues/v1/reservations/r2/modify": write(({ version, ...body }) => body as Partial<Reservation>, bo),
    "POST /v1/venues/v1/reservations/r1/late/acknowledge": write(() => ({ lateAcknowledgedAt: "2030-01-01T20:00:00Z" })),
  });
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <ServiceView venueId="v1" />
    </NavigationProvider>,
  );
  const user = userEvent.setup({ advanceTimers: (ms) => (vi.isFakeTimers() ? vi.advanceTimersByTime(ms) : undefined) });
  return {
    user,
    api,
    server,
    wifi(on: boolean) {
      up = on;
      act(() => void window.dispatchEvent(new Event(on ? "online" : "offline")));
    },
    /** The next write is saved and its answer never arrives. */
    loseNextAnswer: () => void (loseAnswer = true),
    posts: () => api.requests.filter((r) => r.method === "POST"),
  };
}

const list = () => screen.getByRole("region", { name: "Tonight's reservations" });
const open = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await screen.findByRole("region", { name: "Tonight's reservations" });
  const back = within(list()).queryByRole("button", { name: "Back to the list" });
  if (back) await user.click(back);
  await user.click(within(list()).queryByRole("button", { name }) ?? (await within(list()).findByRole("button", { name })));
};
const press = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(within(list()).getByRole("button", { name }));
const panelAsks = () => within(list()).queryByRole("button", { name: "Send again" });
/** The screen says by itself, in its own words, that it could not read again. */
const FAILED = /Could not (update the|assign|mark it|move)|It was not saved/;
/** The message, not the panel: both say it. */
const message = (text: RegExp) => screen.findByText(text, { selector: "[data-title]" });

/** Keeps the writes to `path` without an answer until the test says how each one ends. */
function hold(path: RegExp) {
  const answered = window.fetch;
  const held: { arrive: () => void; fail: () => void; refuse: (code: string, status?: number) => void }[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo, init?: RequestInit) =>
    init?.method === "POST" && path.test(String(input))
      ? new Promise((resolve, reject) =>
          held.push({
            arrive: () => resolve(answered(input, init)),
            fail: () => reject(new TypeError("Failed to fetch")),
            refuse: (code, status = 409) => resolve(new Response(JSON.stringify({ code }), { status })),
          }),
        )
      : answered(input, init),
  );
  return held;
}

const dialog = () => screen.getByRole("dialog");
/** By keyboard, which answers a question at once. A finger is asked to wait until it can have read it. */
async function confirmNoShow(user: ReturnType<typeof userEvent.setup>) {
  within(dialog()).getByRole("button", { name: "No-show" }).focus();
  await user.keyboard("{Enter}");
}
const PAST = { time: "00:00", date: "2020-01-01" };

// Sonner takes a dismissed message out 200 ms later, on a timer that unmounting does not cancel. Still waiting when
// the file ends, it fires with no window and fails the run.
const toastsRemoved = () => waitFor(() => expect(document.querySelector('[data-sonner-toast][data-removed="true"]')).toBeNull());

describe("ServiceView, a write of one booking and the dialog of another", () => {
  afterEach(async () => {
    await toastsRemoved();
    vi.useRealTimers();
    resetApiMocks();
  });

  it.each([
    ["fails", "fail"],
    ["arrives late", "arrive"],
  ] as const)("leaves the tables of the next booking to be chosen and saved when the one before %s", async (_, end) => {
    const { user, server } = setup();
    await open(user, /Ana Ruiz/);
    const held = hold(/reservations\/r1\//);
    await press(user, "Change table");
    await user.click(await within(dialog()).findByRole("button", { name: /Table 2/ }));
    await user.click(within(dialog()).getByRole("button", { name: /Table 3/ }));
    await user.click(within(dialog()).getByRole("button", { name: "Save tables" }));
    await user.click(within(dialog()).getAllByRole("button", { name: "Close" })[0]);

    await press(user, "Back to the list");
    await press(user, "Seated");
    await open(user, /Bo/);
    await press(user, "Change table");
    await user.click(await within(dialog()).findByRole("button", { name: /Table 1/ }));
    await user.click(within(dialog()).getByRole("button", { name: /Table 3/ }));
    expect(within(dialog()).getByRole("button", { name: "Save tables" })).toBeEnabled();

    act(() => held[0][end]());
    expect(await message(end === "fail" ? /We do not know if it was saved: Ana Ruiz/ : /^Tables assigned$/)).toBeInTheDocument();
    if (end === "arrive") expect(screen.getByText(/Ana Ruiz · 2 guests · 21:00 · Tables: Table 3$/)).toBeInTheDocument();
    await act(async () => {});
    expect(dialog()).toHaveTextContent("Bo");
    expect(within(dialog()).getByRole("button", { name: "Save tables" })).toBeEnabled();
    expect(server.bo.tables).toEqual(["t1"]);
  });

  it("keeps what is typed for another booking when the edit before it arrives", async () => {
    const { user } = setup();
    await open(user, /Ana Ruiz/);
    const held = hold(/reservations\/r1\//);
    await press(user, "Edit");
    await user.type(within(dialog()).getByLabelText("Note"), "By the window");
    await user.click(within(dialog()).getByRole("button", { name: "Save" }));
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));

    await press(user, "Back to the list");
    await press(user, "Seated");
    await open(user, /Bo/);
    await press(user, "Edit");
    await user.type(within(dialog()).getByLabelText("Note"), "Nut allergy");
    act(() => held[0].arrive());

    expect(await message(/^Reservation updated$/)).toBeInTheDocument();
    expect(screen.getByText("Ana Ruiz · 21:00")).toBeInTheDocument();
    expect(within(dialog()).getByLabelText("Note")).toHaveValue("Nut allergy");
    expect(within(dialog()).getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("warns of an edit without an answer as of any other write", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = setup();
    await open(user, /Ana Ruiz/);
    hold(/reservations\/r1\//);
    await press(user, "Edit");
    await user.type(within(dialog()).getByLabelText("Note"), "By the window");
    await user.click(within(dialog()).getByRole("button", { name: "Save" }));
    await act(() => vi.advanceTimersByTimeAsync(SLOW_MS));

    expect(await message(/We do not know if it was saved: Ana Ruiz · 21:00\. Look in the agenda/)).toBeInTheDocument();
  });

  it("does not put the tables of a booking refused late over the dialog of another's", async () => {
    const { user } = setup({ tables: [] });
    await open(user, /Ana Ruiz/);
    const held = hold(/reservations\/r1\//);
    await press(user, "Seat");
    await press(user, "Back to the list");
    await press(user, "Seated");
    await open(user, /Bo/);
    await press(user, "Change table");
    act(() => held[0].refuse("table_required"));

    expect(await message(/Assign a table/i)).toBeInTheDocument();
    expect(dialog()).toHaveTextContent("Bo");
  });

  it("never brings the question of a no-show back by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user, server } = setup(PAST);
    await open(user, /Ana Ruiz/);
    const held = hold(/reservations\/r1\//);
    await press(user, "No-show");
    await confirmNoShow(user);
    await act(() => vi.advanceTimersByTimeAsync(SLOW_MS));
    // Another table is marked meanwhile, and then the first answer comes.
    await press(user, "Back to the list");
    await press(user, "Seated");
    await open(user, /Bo/);
    await press(user, "Mark as attended");
    await waitFor(() => expect(server.bo.status).toBe("attended"));
    act(() => held[0].arrive());
    await waitFor(() => expect(server.ana.status).toBe("no_show"));
    await act(() => vi.advanceTimersByTimeAsync(SLOW_MS));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not send a no-show once the party was seated while the booking was being read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user, server, posts } = setup(PAST);
    await open(user, /Ana Ruiz/);
    const held = hold(/reservations\/r1\/status/);
    const answered = window.fetch;
    let read = () => {};
    vi.stubGlobal("fetch", (input: RequestInfo, init?: RequestInit) =>
      !init?.method && String(input).endsWith("/reservations/r1")
        ? new Promise((resolve) => void (read = () => resolve(answered(input, init))))
        : answered(input, init),
    );
    await press(user, "No-show");
    await confirmNoShow(user);
    await act(() => vi.advanceTimersByTimeAsync(SLOW_MS));
    // She walks in: the host seats her, and only then does the read of the no-show come back.
    await press(user, "Seat");
    await act(async () => read());

    expect(await message(/It was not saved: Ana Ruiz .* No-show\.$/)).toBeInTheDocument();
    act(() => held[0].arrive());
    await waitFor(() => expect(server.ana.status).toBe("seated"));
    expect(posts().map((r) => (r.body as { status: string }).status)).toEqual(["seated"]);
  });

  it("does not mark as a no-show a booking that changed since it was asked", async () => {
    const { user, server, posts } = setup(PAST);
    await open(user, /Ana Ruiz/);
    await press(user, "No-show");
    // She says she is late while the question is on the screen.
    Object.assign(server.ana, { lateMinutes: 20, version: 2 });
    await confirmNoShow(user);

    expect(await message(/It was not saved: Ana Ruiz .* No-show\. This reservation changed/)).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
    expect(server.ana.status).toBe("booked");
  });
});

describe("ServiceView with the wifi gone", () => {
  afterEach(async () => {
    await toastsRemoved();
    vi.useRealTimers();
    resetApiMocks();
    act(() => void window.dispatchEvent(new Event("online")));
  });

  it("says that it is not known whether the mark was saved, and leaves every button usable", async () => {
    const { user, wifi, posts } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Seat");

    expect(await message(/We do not know if it was saved: Ana Ruiz · 2 guests · 21:00 · Tables: Table 2 · Seat\. Look in the agenda/)).toBeInTheDocument();
    expect(list()).toHaveTextContent("We do not know if it was saved: Seat.");
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    expect(within(list()).getByRole("button", { name: "Seat" })).toBeEnabled();
    expect(posts()).toHaveLength(1);

    await press(user, "Back to the list");
    expect(within(list()).getByRole("button", { name: /Ana Ruiz/ })).toHaveTextContent("Not confirmed");
    await press(user, "Seated");
    await open(user, /Bo/);
    expect(within(list()).getByRole("button", { name: "Mark as attended" })).toBeEnabled();
    expect(within(list()).getByRole("button", { name: "Change table" })).toBeEnabled();
    expect(panelAsks()).not.toBeInTheDocument();
  });

  it("sends nothing by itself when the network returns, and sends again under the same key when asked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user, wifi, posts, server } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Seat");
    await message(/We do not know if it was saved/);
    wifi(true);
    await act(() => vi.advanceTimersByTimeAsync(LOOK_MS * 3));
    expect(posts()).toHaveLength(1);
    expect(server.ana.status).toBe("booked");
    expect(panelAsks()).toBeInTheDocument();

    await user.click(panelAsks()!);
    await waitFor(() => expect(server.ana.status).toBe("seated"));
    const keys = posts().map((r) => r.headers["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    await waitFor(() => expect(screen.queryByText(/We do not know/)).not.toBeInTheDocument());
    expect(panelAsks()).not.toBeInTheDocument();
  });

  it("brings back a message that was closed, when it is sent again from the panel", async () => {
    const { user, wifi } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Seat");
    await message(/We do not know if it was saved/);
    // What a person does with the close button, which the test toaster does not draw.
    act(() => void toast.dismiss());
    await waitFor(() => expect(screen.queryByText(/Look in the agenda/)).not.toBeInTheDocument());
    await user.click(panelAsks()!);

    expect(await message(/We do not know if it was saved: .* Look in the agenda/)).toBeInTheDocument();
  });

  it("takes the message away by itself once what is stored shows it saved", async () => {
    const { user, posts, loseNextAnswer } = setup();
    await open(user, /Ana Ruiz/);
    loseNextAnswer();
    await press(user, "Seat");
    await message(/We do not know if it was saved/);
    act(() => void window.dispatchEvent(new Event("online")));

    expect(await screen.findByText("Confirmed: it was saved.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/We do not know/)).not.toBeInTheDocument());
    expect(posts()).toHaveLength(1);
  });

  it("does not send it when the table is another party's by then, and says so", async () => {
    const { user, wifi, posts, server } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Seat");
    await message(/We do not know if it was saved/);
    // Meanwhile another device: Ana did not come, and somebody else sits at her table.
    Object.assign(server.ana, { status: "no_show", version: 2 });
    server.floor[1] = table("t2", "Table 2", { occupied: true, reservationId: "r9" });
    wifi(true);

    expect(await message(/It will not be sent again: Ana Ruiz .* Table 2 now belongs to another party/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument());
    expect(posts()).toHaveLength(1);
  });

  it("asks whether it may before it sends again, without waiting for the next look", async () => {
    const { user, posts, server, wifi } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Seat");
    await message(/We do not know if it was saved/);
    wifi(true);
    // The look of the returning network saw nothing new. The table is taken after it.
    await act(async () => {});
    server.floor[1] = table("t2", "Table 2", { occupied: true, reservationId: "r9" });
    await user.click(panelAsks()!);

    expect(await message(/Table 2 now belongs to another party/)).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
  });

  it("does not send it when the booking changed since it was pressed", async () => {
    const { user, wifi, posts, server } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Seat");
    await message(/We do not know if it was saved/);
    Object.assign(server.ana, { partySize: 3, version: 2 });
    wifi(true);

    expect(await message(/The booking has changed since/)).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
  });

  it("does not hold the buttons grey while an answer is late", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = setup();
    await open(user, /Ana Ruiz/);
    const answered = window.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo, init?: RequestInit) => (init?.method === "POST" ? new Promise(() => {}) : answered(input, init)));
    await press(user, "Seat");
    expect(within(list()).getByRole("button", { name: "Seat" })).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(SLOW_MS));

    expect(within(list()).getByRole("button", { name: "Seat" })).toBeEnabled();
    expect(panelAsks()).toBeInTheDocument();
  });

  it("closes the question of a no-show and says the same", async () => {
    const { user, wifi } = setup({ time: "00:00", date: "2020-01-01" });
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "No-show");
    // By keyboard, which answers a question at once. A finger is asked to wait until it can have read it.
    within(screen.getByRole("dialog")).getByRole("button", { name: "No-show" }).focus();
    await user.keyboard("{Enter}");

    expect(await message(/We do not know if it was saved: .* No-show\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("says the same of a booking dragged to a table, and moves it once", async () => {
    const { user, wifi, posts, server } = setup();
    await screen.findByRole("region", { name: "Tonight's reservations" });
    const row = await within(list()).findByRole("button", { name: /Ana Ruiz/ });
    const target = await screen.findByRole("button", { name: /^Table 3/ });
    document.elementFromPoint = () => target;
    wifi(false);
    fireEvent.pointerDown(row, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 0 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 200, clientY: 0 });

    expect(await message(/We do not know if it was saved: Ana Ruiz · 2 guests · 21:00 · Tables: Table 3\./)).toBeInTheDocument();
    wifi(true);
    // Letting go of a drag swallows the click that comes with it.
    await new Promise((done) => setTimeout(done, 60));
    await user.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(server.ana.tables).toEqual(["t3"]));
    expect(posts().map((r) => r.headers["Idempotency-Key"])).toEqual([posts()[0].headers["Idempotency-Key"], posts()[0].headers["Idempotency-Key"]]);
  });

  it("closes the dialog of a change of table and says the same", async () => {
    const { user, wifi, server } = setup();
    await open(user, /Ana Ruiz/);
    await press(user, "Change table");
    const dialog = screen.getByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: /Table 2/ }));
    await user.click(within(dialog).getByRole("button", { name: /Table 3/ }));
    wifi(false);
    await user.click(within(dialog).getByRole("button", { name: "Save tables" }));

    expect(await message(/We do not know if it was saved: .* Tables: Table 3\./)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    wifi(true);
    await user.click(panelAsks()!);
    expect(await screen.findByText("Tables assigned")).toBeInTheDocument();
    expect(server.ana.tables).toEqual(["t3"]);
  });

  it("does not say that the edit failed, and takes its message away once it is saved", async () => {
    const { user, wifi } = setup();
    await open(user, /Ana Ruiz/);
    await press(user, "Edit");
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("Note"), "By the window");
    wifi(false);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await message(/We do not know if it was saved: Ana Ruiz · 21:00\. Look in the agenda/)).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    wifi(true);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByText(/We do not know/)).not.toBeInTheDocument());
  });

  it("says the same of a late notice marked as seen", async () => {
    const { user, wifi, server } = setup({ lateMinutes: 10 });
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Mark as seen");

    expect(await message(/We do not know if it was saved: .* Mark as seen\./)).toBeInTheDocument();
    expect(screen.queryByText("Could not mark it as seen.")).not.toBeInTheDocument();
    wifi(true);
    await user.click(panelAsks()!);
    await waitFor(() => expect(server.ana.lateAcknowledgedAt).toBeTruthy());
  });

  it("keeps an undo that got no answer within reach", async () => {
    const { user, wifi, server, posts } = setup();
    await open(user, /Ana Ruiz/);
    await press(user, "Seat");
    const undo = await screen.findByRole("button", { name: "Undo" });
    wifi(false);
    await user.click(undo);

    expect(await message(/We do not know if it was saved: .* Undo\./)).toBeInTheDocument();
    wifi(true);
    await user.click(panelAsks()!);
    await waitFor(() => expect(server.ana.status).toBe("booked"));
    expect(posts().slice(1).map((r) => r.headers["Idempotency-Key"])).toEqual([posts()[1].headers["Idempotency-Key"], posts()[1].headers["Idempotency-Key"]]);
  });

  it("tells an account that leaves only that something was left unconfirmed", async () => {
    const { user, wifi } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await press(user, "Seat");
    await message(/We do not know if it was saved/);
    let said: string[] = [];
    act(() => void (said = leaveBookingWrites()));

    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain("Ana");
    expect(panelAsks()).not.toBeInTheDocument();
  });
});

describe("ServiceView, a corrected name and contact whose answer is lost", () => {
  afterEach(async () => {
    await toastsRemoved();
    vi.useRealTimers();
    resetApiMocks();
  });

  type User = ReturnType<typeof userEvent.setup>;
  const save = (user: User) => user.click(within(dialog()).getByRole("button", { name: "Save" }));
  const cancel = (user: User) => user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
  async function correct(user: User, name: string, contact: string) {
    await press(user, "Edit");
    for (const [label, value] of [["Guest name", name], ["Contact", contact]]) {
      await user.clear(within(dialog()).getByLabelText(label));
      await user.type(within(dialog()).getByLabelText(label), value);
    }
    await save(user);
  }
  /** Long enough for a message to come, or for one that was dismissed to leave the page. */
  const settle = () => act(() => new Promise((done) => setTimeout(done, 300)));
  const DOUBT = /We do not know if it was saved: Ana Ruiz · 21:00\. Look in the agenda/;
  const keys = (posts: RecordedRequest[]) => posts.map((r) => r.headers["Idempotency-Key"]);

  it("sends nothing by itself when the network returns, and the same write when it is saved again", async () => {
    const { user, wifi, server, posts, loseNextAnswer } = setup();
    await open(user, /Ana Ruiz/);
    loseNextAnswer();
    await correct(user, "Eva Gil", "+34600111222");

    expect(await message(DOUBT)).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    wifi(false);
    wifi(true);
    await act(async () => {});
    expect(posts()).toHaveLength(1);

    await save(user);
    expect(await message(/^Reservation updated$/)).toBeInTheDocument();
    expect(screen.getByText("Eva Gil · 21:00")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(posts()[1].body).toEqual(posts()[0].body);
    expect(new Set(keys(posts())).size).toBe(1);
    expect(server.ana).toMatchObject({ version: 2, guest: { name: "Eva Gil", contact: "+34600111222" } });
    await waitFor(() => expect(screen.queryByText(/We do not know/)).not.toBeInTheDocument());
  });

  it("repeats the same write after another booking was corrected in between", async () => {
    const { user, wifi, server, posts } = setup();
    await open(user, /Ana Ruiz/);
    wifi(false);
    await correct(user, "Eva Gil", "+34600111222");
    await message(DOUBT);
    await cancel(user);
    wifi(true);

    await press(user, "Back to the list");
    await press(user, "Seated");
    await open(user, /Bo/);
    await correct(user, "Bob", "+34600333444");
    await waitFor(() => expect(server.bo.guest.name).toBe("Bob"));
    expect(await message(DOUBT)).toBeInTheDocument();

    await press(user, "Back to the list");
    await press(user, "All");
    await open(user, /Ana Ruiz/);
    await correct(user, "Eva Gil", "+34600111222");
    await waitFor(() => expect(server.ana.guest.name).toBe("Eva Gil"));
    const [first, other, again] = keys(posts());
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  it("stays in doubt when what comes back says nothing of the first send", async () => {
    const { user } = setup();
    await open(user, /Ana Ruiz/);
    const held = hold(/reservations\/r1\/modify/);
    await correct(user, "Eva Gil", "+34600111222");
    act(() => held[0].fail());
    await message(DOUBT);
    await waitFor(() => expect(within(dialog()).getByRole("button", { name: "Save" })).toBeEnabled());
    await save(user);
    act(() => held[1].refuse("venue_busy", 503));

    await waitFor(() => expect(within(dialog()).getByRole("button", { name: "Save" })).toBeEnabled());
    await settle();
    expect(await message(DOUBT)).toBeInTheDocument();
    expect(screen.queryByText(/so this one was not/)).not.toBeInTheDocument();
  });

  it("does not doubt a write that a second send showed as saved when the first one fails late", async () => {
    const { user, server } = setup();
    await open(user, /Ana Ruiz/);
    const held = hold(/reservations\/r1\/modify/);
    await correct(user, "Eva Gil", "+34600111222");
    await cancel(user);
    await correct(user, "Eva Gil", "+34600111222");
    act(() => held[1].arrive());
    expect(await message(/^Reservation updated$/)).toBeInTheDocument();
    act(() => held[0].fail());
    await settle();

    expect(server.ana.version).toBe(2);
    expect(screen.queryByText(/We do not know/)).not.toBeInTheDocument();
  });
});
