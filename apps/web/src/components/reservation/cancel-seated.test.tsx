import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgendaView } from "@/components/agenda/agenda-view";
import { NavigationProvider } from "@/components/layout/navigation";
import type { Reservation } from "@/lib/api";
import { rememberReservation } from "@/lib/reservation-cache";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";

const PATH = "/v1/venues/v1/reservations/r1";

const seated = (over: Partial<Reservation> = {}): Reservation => ({
  id: "r1",
  venueId: "v1",
  date: "2026-11-20",
  serviceDate: "2026-11-20",
  time: "20:30",
  service: "dinner",
  partySize: 4,
  status: "seated",
  version: 2,
  bookedVia: "staff",
  guest: { name: "Ana López" },
  tables: ["t1"],
  undoTo: "booked",
  ...over,
});

/** The agenda with one booking, and a fake engine that saves what is written. */
function setup(initial: Reservation) {
  let now = initial;
  const save = (next: Partial<Reservation>) => {
    now = { ...now, ...next, version: now.version + 1 };
    return { body: now };
  };
  const api = mockApi({
    "GET /v1/venues/v1/agenda": () => ({ body: { reservations: [now] } }),
    "GET /v1/venues/v1/tables": { body: { tables: [] } },
    [`POST ${PATH}/cancel`]: () => save({ status: "cancelled", undoTo: null, tables: [] }),
    [`POST ${PATH}/status`]: ({ body }) => save({ status: (body as { status: string }).status, undoTo: "seated" }),
  });
  const { queryClient } = renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <AgendaView venueId="v1" />
    </NavigationProvider>,
  );
  return {
    user: userEvent.setup(),
    writes: () => api.writes().map((w) => w.path),
    somebodySeats: () => act(() => rememberReservation(queryClient, "v1", save({ status: "seated", undoTo: "booked" }).body)),
  };
}

type User = ReturnType<typeof userEvent.setup>;
const actions = () => screen.findByRole("button", { name: /^(Actions|Acciones)/ });
const chooseCancel = async (user: User, name = "Cancel") => {
  await user.click(await actions());
  await user.click(await screen.findByRole("menuitem", { name }));
  return screen.findByRole("dialog");
};
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T20:45:00") });
});
afterEach(() => {
  vi.useRealTimers();
  resetApiMocks();
  useUiStore.setState({ locale: "en" });
});

describe("cancelling a party that is already seated", () => {
  it.each([
    {
      locale: "en" as const,
      item: "Cancel",
      name: "Cancel a party that is already seated?",
      says: [
        "20:30, 4 guests, booked by Ana López.",
        "If you cancel, this visit stops counting, as if they had never come, and that cannot be undone.",
        "If they have already finished, mark it as attended and it keeps counting.",
      ],
      buttons: ["Keep seated", "Cancel reservation", "Mark attended"],
    },
    {
      locale: "es" as const,
      item: "Cancelar",
      name: "¿Cancelar a un grupo que ya está sentado?",
      says: [
        "20:30, 4 personas, a nombre de Ana López.",
        "Si cancelas, esta visita deja de contar, como si no hubieran venido, y no se puede deshacer.",
        "Si ya han terminado, márcala como atendida y seguirá contando.",
      ],
      buttons: ["Dejar sentada", "Cancelar reserva", "Marcar como atendida"],
    },
  ])("says what is lost, to a screen reader too, and writes nothing yet ($locale)", async ({ locale, item, name, says, buttons }) => {
    useUiStore.setState({ locale });
    const { user, writes } = setup(seated());
    const dialog = await chooseCancel(user, item);
    expect(dialog).toHaveAccessibleName(name);
    for (const text of says) expect(dialog).toHaveAccessibleDescription(expect.stringContaining(text));
    for (const button of buttons) expect(within(dialog).getByRole("button", { name: button })).toBeEnabled();
    expect(writes()).toEqual([]);
  });

  it("marks it as attended instead, which can be undone", async () => {
    const { user, writes } = setup(seated());
    await user.click(within(await chooseCancel(user)).getByRole("button", { name: "Mark attended" }));
    await closed();
    expect(writes()).toEqual([`${PATH}/status`]);
    expect(await screen.findByText("Attended")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("cancels it when that is what they want", async () => {
    const { user, writes } = setup(seated());
    await user.click(within(await chooseCancel(user)).getByRole("button", { name: "Cancel reservation" }));
    await closed();
    expect(writes()).toEqual([`${PATH}/cancel`]);
    expect(await screen.findByText("Cancelled")).toBeInTheDocument();
  });

  it("starts the keyboard on the answer that changes nothing, and gives the focus back to the row", async () => {
    const { user, writes } = setup(seated());
    (await actions()).focus();
    await user.keyboard("{Enter}");
    (await screen.findByRole("menuitem", { name: "Cancel" })).focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog");
    const focused = [];
    for (let i = 0; i < 3; i++) {
      focused.push(document.activeElement?.textContent);
      await user.tab();
    }
    expect(focused).toEqual(["Keep seated", "Cancel reservation", "Mark attended"]);
    within(dialog).getByRole("button", { name: "Keep seated" }).focus();
    await user.keyboard("{Enter}");
    await closed();
    expect(await actions()).toHaveFocus();
    expect(writes()).toEqual([]);
  });

  it("says it too when somebody seats the party while the question is open", async () => {
    const { user, somebodySeats } = setup(seated({ status: "booked", undoTo: null }));
    expect(await chooseCancel(user)).toHaveAccessibleName("Cancel this reservation?");
    somebodySeats();
    expect(await screen.findByRole("dialog", { name: "Cancel a party that is already seated?" })).toBeInTheDocument();
  });

  it("leaves the question of another booking alone while that mark has no answer, and when it arrives", async () => {
    const both = [seated(), seated({ id: "r2", time: "21:00", guest: { name: "Bea Soto" }, tables: ["t2"] })];
    mockApi({
      "GET /v1/venues/v1/agenda": () => ({ body: { reservations: both } }),
      "GET /v1/venues/v1/tables": { body: { tables: [] } },
      [`POST ${PATH}/status`]: { body: { ...seated(), status: "attended", version: 3, undoTo: "seated" } },
    });
    const answered = window.fetch;
    let arrive = () => {};
    vi.stubGlobal("fetch", (input: RequestInfo, init?: RequestInit) =>
      init?.method === "POST" && String(input).endsWith(`${PATH}/status`)
        ? new Promise((resolve) => (arrive = () => resolve(answered(input, init))))
        : answered(input, init),
    );
    renderWithApp(
      <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
        <AgendaView venueId="v1" />
      </NavigationProvider>,
    );
    const user = userEvent.setup();
    const cancelOf = async (guest: string) => {
      await user.click(await screen.findByRole("button", { name: new RegExp(`^Actions.*${guest}`) }));
      await user.click(await screen.findByRole("menuitem", { name: "Cancel" }));
      return screen.findByRole("dialog");
    };

    await user.click(within(await cancelOf("Ana")).getByRole("button", { name: "Mark attended" }));
    await closed();
    const bea = await cancelOf("Bea");
    for (const button of ["Keep seated", "Cancel reservation", "Mark attended"])
      expect(within(bea).getByRole("button", { name: button })).toBeEnabled();
    await act(async () => arrive());
    expect(await screen.findByRole("button", { name: "Undo", hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(expect.stringContaining("Bea Soto"));
  });
});
