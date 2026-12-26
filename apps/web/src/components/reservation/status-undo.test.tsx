import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgendaView } from "@/components/agenda/agenda-view";
import { NavigationProvider } from "@/components/layout/navigation";
import { ServiceView } from "@/components/service/service-view";
import type { FloorTable, Reservation, Role } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";

const HOUR = "2026-11-20T20:30:00";
const PATH = "/v1/venues/v1/reservations/r1";
const TABLE: FloorTable = { id: "t1", name: "Table 1", seats: 4, zone: "", shape: "rect", posX: 0, posY: 0, rotation: 0, occupied: false };

const booking = (over: Partial<Reservation> = {}): Reservation => ({
  id: "r1",
  venueId: "v1",
  date: "2026-11-20",
  serviceDate: "2026-11-20",
  time: "20:30",
  service: "dinner",
  partySize: 4,
  status: "booked",
  version: 1,
  bookedVia: "staff",
  guest: { name: "Ana López" },
  tables: ["t1"],
  undoTo: null,
  ...over,
});

const CAME_FROM: Record<string, "booked" | "seated"> = { seated: "booked", no_show: "booked", attended: "seated" };

/** A fake engine with one booking: it moves its status as the API does, and `refuse` answers instead when it returns something. */
function setup(
  view: "agenda" | "service",
  initial: Reservation,
  { role = "write" as Role, refuse = (_write: string): MockResponse | undefined => undefined } = {},
) {
  const state = { now: initial };
  const save = (next: Partial<Reservation>) => {
    state.now = { ...state.now, ...next, version: state.now.version + 1 };
    return { body: state.now };
  };
  const api = mockApi({
    "GET /v1/venues/v1/agenda": () => ({ body: { reservations: [state.now] } }),
    "GET /v1/venues/v1/tables": { body: { tables: [TABLE] } },
    "GET /v1/venues/v1/floor": { body: { tables: [TABLE] } },
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    [`GET ${PATH}`]: () => ({ body: state.now }),
    [`POST ${PATH}/status`]: ({ body }) => {
      const { status } = body as { status: string };
      return refuse(status) ?? save({ status, undoTo: CAME_FROM[status], lateMinutes: null });
    },
    [`POST ${PATH}/status/undo`]: ({ body }) => {
      const refused = refuse("undo");
      if (refused) return refused;
      if ((body as { version: number }).version !== state.now.version) return { status: 409, body: { code: "reservation_changed" } };
      return save({ status: CAME_FROM[state.now.status], undoTo: state.now.status === "attended" ? "booked" : null });
    },
  });
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role }}>
      {view === "agenda" ? <AgendaView venueId="v1" /> : <ServiceView venueId="v1" />}
    </NavigationProvider>,
  );
  const writes = () =>
    api.writes().map((w) => (w.path.endsWith("/undo") ? `undo ${(w.body as { version: number }).version}` : (w.body as { status: string }).status));
  return { state, writes, user: userEvent.setup() };
}

type User = ReturnType<typeof userEvent.setup>;
const row = async () => (await screen.findByText("Ana López")).closest("[data-slot=reservation-row]") as HTMLElement;
const openMenu = async (user: User) => user.click(within(await row()).getByRole("button", { name: /^(Actions|Acciones)/ }));
const choose = async (user: User, name: string) => {
  await openMenu(user);
  await user.click(await screen.findByRole("menuitem", { name }));
};
const undoButton = () => screen.findByRole("button", { name: "Undo" });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(HOUR) });
});
afterEach(() => {
  vi.useRealTimers();
  resetApiMocks();
  useUiStore.setState({ locale: "en" });
});

describe("marking a no-show", () => {
  it.each([
    { at: "2026-11-20T20:29:00", offered: 0 },
    { at: HOUR, offered: 1 },
  ])("is offered $offered times in the agenda at $at", async ({ at, offered }) => {
    vi.setSystemTime(new Date(at));
    const { user } = setup("agenda", booking());
    await openMenu(user);
    await screen.findByRole("menuitem", { name: "Cancel" });
    expect(screen.queryAllByRole("menuitem", { name: "No-show" })).toHaveLength(offered);
  });

  it.each([
    { at: "2026-11-20T20:29:00", offered: 0 },
    { at: HOUR, offered: 1 },
  ])("is offered $offered times in the booking's panel and under the finger at $at", async ({ at, offered }) => {
    vi.setSystemTime(new Date(at));
    const { user } = setup("service", booking());
    const line = await screen.findByRole("button", { name: /Ana López/ });
    const slide = line.closest("[data-slot=swipe-row]") as HTMLElement;
    fireEvent.pointerDown(slide, { pointerType: "touch", clientX: 300, clientY: 10 });
    fireEvent.pointerMove(slide, { pointerType: "touch", clientX: 270, clientY: 10 });
    fireEvent.pointerMove(slide, { pointerType: "touch", clientX: 60, clientY: 10 });
    fireEvent.pointerUp(slide, { pointerType: "touch", clientX: 60, clientY: 10 });
    expect(screen.getByRole("button", { name: "Table" })).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "No-show" })).toHaveLength(offered);
    if (offered) {
      await user.click(screen.getByRole("button", { name: "No-show" }));
      await user.click(await screen.findByRole("button", { name: "Keep waiting" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }
    fireEvent.pointerDown(document.body);
    await user.click(screen.getByRole("button", { name: /Ana López/ }));
    await screen.findByRole("heading", { name: "Ana López" });
    expect(screen.queryAllByRole("button", { name: "No-show" })).toHaveLength(offered);
  });

  it("asks first, says whose table is freed, and writes nothing when they keep waiting", async () => {
    useUiStore.setState({ locale: "es" });
    const { user, writes } = setup("agenda", booking());
    await choose(user, "No se presentó");
    const dialog = await screen.findByRole("dialog", { name: "¿No se ha presentado?" });
    expect(dialog).toHaveTextContent("20:30, 4 personas, a nombre de Ana López. Su mesa queda libre y se podrá volver a dar.");
    await user.click(within(dialog).getByRole("button", { name: "Seguir esperando" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes()).toEqual([]);

    await choose(user, "No se presentó");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "No se presentó" }));
    await waitFor(() => expect(writes()).toEqual(["no_show"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("does not speak of a table when the booking has none", async () => {
    const { user } = setup("agenda", booking({ tables: [], guest: {} }));
    await user.click(await screen.findByRole("button", { name: /^Actions/ }));
    await user.click(await screen.findByRole("menuitem", { name: "No-show" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("20:30, 4 guests, no name.");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("freed");
  });

  it("says it is not time yet when this device's clock runs ahead of the server's", async () => {
    const { user } = setup("agenda", booking(), { refuse: () => ({ status: 409, body: { code: "invalid_transition" } }) });
    await choose(user, "No-show");
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "No-show" }));
    expect(await screen.findByText("It is not time for this reservation yet.")).toBeInTheDocument();
  });

  it("says what the booking is now when somebody seated it while the question was open", async () => {
    const { user, state } = setup("agenda", booking(), { refuse: () => ({ status: 409, body: { code: "invalid_transition" } }) });
    await choose(user, "No-show");
    state.now = booking({ status: "seated", version: 2 });
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "No-show" }));
    expect(await screen.findByText("That reservation had already changed. It is now: Seated.")).toBeInTheDocument();
  });
});

describe("undoing a wrong touch", () => {
  it.each([
    { from: booking(), item: "Seat", undone: "Undone: it is booked again.", badge: "Booked", asks: false },
    { from: booking(), item: "No-show", undone: "Undone: it is booked again.", badge: "Booked", asks: true },
    { from: booking({ status: "seated", undoTo: "booked" }), item: "Mark attended", undone: "Undone: it is seated again.", badge: "Seated", asks: false },
  ])("takes back $item from the message, with the version it left", async ({ from, item, undone, badge, asks }) => {
    const { user, writes } = setup("agenda", from);
    await choose(user, item);
    if (asks) await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: item }));
    await user.click(await undoButton());
    expect(await screen.findByText(undone)).toBeInTheDocument();
    expect(writes()[1]).toBe("undo 2");
    expect(within(await row()).getByText(badge)).toBeInTheDocument();
  });

  it("takes a no-show back in Service, where the booking had left the list", async () => {
    const { user } = setup("service", booking());
    await user.click(await screen.findByRole("button", { name: /Ana López/ }));
    await user.click(await screen.findByRole("button", { name: "No-show" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "No-show" }));
    expect(await screen.findByText("No reservations here.")).toBeInTheDocument();
    await user.click(await undoButton());
    expect(await screen.findByRole("heading", { name: "Ana López" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Tonight's reservations" })).toHaveTextContent("Table 1");
  });

  it.each([
    { status: "no_show", undoTo: "booked" as const, item: 'Undo "No-show"' },
    { status: "attended", undoTo: "seated" as const, item: 'Undo "Attended"' },
    { status: "seated", undoTo: "booked" as const, item: 'Undo "Seated"' },
  ])("stays in the agenda's row menu once the message is gone: $item", async ({ item, ...over }) => {
    const { user, writes } = setup("agenda", booking({ ...over, version: 5 }));
    await choose(user, item);
    await waitFor(() => expect(writes()).toEqual(["undo 5"]));
  });

  it("is not offered for a walk-in, which was born seated", async () => {
    const { user } = setup("agenda", booking({ status: "seated", undoTo: null }));
    await openMenu(user);
    await screen.findByRole("menuitem", { name: "Mark attended" });
    expect(screen.queryByRole("menuitem", { name: /^Undo/ })).not.toBeInTheDocument();
  });

  it("is not offered to a role that only reads", async () => {
    const { user } = setup("agenda", booking({ status: "no_show", undoTo: "booked" }), { role: "read" });
    await openMenu(user);
    await screen.findByRole("menuitem", { name: "View trace" });
    expect(screen.queryByRole("menuitem", { name: /^Undo/ })).not.toBeInTheDocument();
  });

  it("leaves one Undo on the screen, of the last change", async () => {
    const { user, writes } = setup("agenda", booking());
    await choose(user, "Seat");
    await undoButton();
    await choose(user, "Mark attended");
    await screen.findByText("Status changed to Attended");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1));
    await user.click(await undoButton());
    expect(await screen.findByText("Undone: it is seated again.")).toBeInTheDocument();
    expect(writes()).toEqual(["seated", "attended", "undo 3"]);

    await choose(user, "Mark attended");
    await waitFor(() => expect(screen.queryByText("Undone: it is seated again.")).not.toBeInTheDocument());
  });

  it("says that the late notice is lost when the booking had one", async () => {
    const { user } = setup("agenda", booking({ lateMinutes: 15 }));
    await choose(user, "Seat");
    await user.click(await undoButton());
    expect(
      await screen.findByText("Undone: it is booked again. They had said they were 15 min late, and that notice cannot be recovered."),
    ).toBeInTheDocument();
  });
});

describe("two touches on Undo", () => {
  const SAVED = [
    { from: booking(), item: "Seat", menu: 'Undo "Seated"', undone: "Undone: it is booked again." },
    { from: booking(), item: "No-show", menu: 'Undo "No-show"', undone: "Undone: it is booked again." },
    { from: booking({ status: "seated", undoTo: "booked" }), item: "Mark attended", menu: 'Undo "Attended"', undone: "Undone: it is seated again." },
  ];
  const mark = async (user: User, item: string) => {
    await choose(user, item);
    if (item === "No-show") await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: item }));
    return undoButton();
  };
  const oneUndo = async (writes: () => string[], undone: string) => {
    expect(await screen.findByText(undone)).toBeInTheDocument();
    // Time for an answer to a second one, which would say that somebody else had changed the booking.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writes().filter((w) => w.startsWith("undo"))).toEqual(["undo 2"]);
    expect(screen.queryByText(/already changed/)).not.toBeInTheDocument();
  };

  it.each(SAVED)("send one, both on the message: $item", async ({ from, item, undone }) => {
    const { user, writes } = setup("agenda", from);
    const button = await mark(user, item);
    fireEvent.click(button);
    fireEvent.click(button);
    await oneUndo(writes, undone);
  });

  it.each(SAVED)("send one, on the row's menu and on the message: $item", async ({ from, item, menu, undone }) => {
    const { user, writes } = setup("agenda", from);
    const button = await mark(user, item);
    await openMenu(user);
    fireEvent.click(await screen.findByRole("menuitem", { name: menu }));
    fireEvent.click(button);
    await oneUndo(writes, undone);
  });

  it("send one when the first was answered and the message is still leaving", async () => {
    const { user, writes } = setup("agenda", booking());
    const button = await mark(user, "Seat");
    fireEvent.click(button);
    await screen.findByText("Undone: it is booked again.");
    expect(button).toBeInTheDocument();
    fireEvent.click(button);
    await oneUndo(writes, "Undone: it is booked again.");
  });

  it("leave the next change of the same booking free to be undone", async () => {
    const { user, writes } = setup("agenda", booking());
    fireEvent.click(await mark(user, "Seat"));
    await screen.findByText("Undone: it is booked again.");
    await choose(user, "Seat");
    await screen.findByText("Status changed to Seated");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1));
    fireEvent.click(await undoButton());
    await waitFor(() => expect(writes()).toEqual(["seated", "undo 2", "seated", "undo 4"]));
  });
});

describe("when it cannot be undone", () => {
  const refusing = (code: string) => (write: string) => (write === "undo" ? { status: 409, body: { code } } : undefined);

  it.each([
    { code: "slot_taken", says: "No se puede deshacer: la mesa de Ana López ya está dada a otra reserva. Ana López sigue como «No se presentó»." },
    { code: "no_suitable_table", says: "No se puede deshacer: a esa hora ya no queda sitio. Sigue como «No se presentó»." },
  ])("says why and what the booking stays as: $code", async ({ code, says }) => {
    useUiStore.setState({ locale: "es" });
    const { user } = setup("agenda", booking({ status: "no_show", undoTo: "booked" }), { refuse: refusing(code) });
    await choose(user, "Deshacer «No se presentó»");
    expect(await screen.findByText(says)).toBeInTheDocument();
    expect(within(await row()).getByText("No se presentó")).toBeInTheDocument();
  });

  it.each([
    { code: "table_occupied", says: "No se puede deshacer: en esa mesa ya hay otro grupo sentado. Sigue como «Atendida»." },
    { code: "table_required", says: "No se puede deshacer: la reserva ya no tiene mesa. Sigue como «Atendida»." },
  ])("says why a closed visit stays closed: $code", async ({ code, says }) => {
    useUiStore.setState({ locale: "es" });
    const { user } = setup("agenda", booking({ status: "attended", undoTo: "seated" }), { refuse: refusing(code) });
    await choose(user, "Deshacer «Atendida»");
    expect(await screen.findByText(says)).toBeInTheDocument();
  });

  it("shows that somebody else undid it first", async () => {
    const { user, state } = setup("agenda", booking());
    await choose(user, "Seat");
    const button = await undoButton();
    state.now = booking({ version: 3 });
    await user.click(button);
    expect(await screen.findByText("That reservation had already changed. It is now: Booked.")).toBeInTheDocument();
    expect(within(await row()).getByText("Booked")).toBeInTheDocument();
  });

  it("offers it again, for the booking as it is now, when only something else had changed", async () => {
    const { user, state, writes } = setup("agenda", booking());
    await choose(user, "Seat");
    const button = await undoButton();
    state.now = { ...state.now, version: 7 };
    await user.click(button);
    expect(await screen.findByText(/changed in the meantime/)).toBeInTheDocument();
    await user.click(await undoButton());
    expect(await screen.findByText("Undone: it is booked again.")).toBeInTheDocument();
    expect(writes()).toEqual(["seated", "undo 2", "undo 7"]);
  });

  it("offers it again when the server did not take it", async () => {
    let broken = true;
    const { user } = setup("service", booking(), {
      refuse: (write) => (write === "undo" && broken ? { status: 503, body: { code: "venue_busy" } } : undefined),
    });
    await user.click(await screen.findByRole("button", { name: /Ana López/ }));
    await user.click(await screen.findByRole("button", { name: "Seat" }));
    await user.click(await undoButton());
    expect(await screen.findByText("It was not undone. Try again.")).toBeInTheDocument();
    // Past the time a pressed message takes to leave, which must not take this one with it.
    await new Promise((resolve) => setTimeout(resolve, 400));
    broken = false;
    await user.click(await undoButton());
    expect(await screen.findByText("Undone: it is booked again.")).toBeInTheDocument();
  });
});
