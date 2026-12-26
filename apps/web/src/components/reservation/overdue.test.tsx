// C156: a party past its planned end is said in words on the plan, on the Service screen and in the Agenda.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgendaView } from "@/components/agenda/agenda-view";
import { FloorCanvas } from "@/components/floor/floor-canvas";
import { FloorView } from "@/components/floor/floor-view";
import { NavigationProvider } from "@/components/layout/navigation";
import { ServiceView } from "@/components/service/service-view";
import type { FloorTable, Reservation } from "@/lib/api";
import { todayIso } from "@/lib/date";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";

const table = (over: Partial<FloorTable> = {}): FloorTable => ({
  id: "t1", name: "Mesa 1", seats: 2, zone: "", shape: "round", posX: 100, posY: 0, rotation: 0, occupied: false, ...over,
});

const booking = (over: Partial<Reservation> = {}): Reservation => ({
  id: "r1", venueId: "v1", date: todayIso(), time: "20:00", service: "cena", partySize: 2, status: "seated",
  version: 1, bookedVia: "staff", guest: { name: "Ana" }, tables: ["t1"], overdueMinutes: 25, ...over,
} as Reservation);

const LATE = booking();
const NEXT = booking({ id: "r2", time: "22:00", status: "booked", guest: { name: "Bo" } as Reservation["guest"], overdueMinutes: null });
const TABLES = [
  table({ occupied: true, reservationId: "r1", partySize: 2, guestName: "Ana", overdueMinutes: 25 }),
  table({ id: "t2", name: "Mesa 2", posX: 300, occupied: true, reservationId: "r3", partySize: 2, guestName: "Cris", overdueMinutes: null }),
];

function setup(view: React.ReactElement, extra: Parameters<typeof mockApi>[0] = {}) {
  mockApi({
    "GET /v1/venues/v1/agenda": { body: { reservations: [LATE, NEXT] } },
    "GET /v1/venues/v1/floor": { body: { tables: TABLES } },
    "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    "GET /v1/venues/v1/reservations/r1": { body: LATE },
    ...extra,
  });
  renderWithApp(<NavigationProvider value={{ goTo: () => {}, role: "write" }}>{view}</NavigationProvider>);
  return { user: userEvent.setup() };
}

const marks = () => [...document.querySelectorAll('[data-slot="overdue-mark"]')].map((el) => el.textContent);

describe.each([
  { locale: "es", said: "Pasada de tiempo · 25 min", mark: "Pasada 25 min", legend: "Pasadas de tiempo", chip: "1 pasada de tiempo", seat: "Sentar", refused: /sigue sentado otro grupo/ },
  { locale: "en", said: "Over time · 25 min", mark: "Over 25 min", legend: "Over time", chip: "1 over time", seat: "Seat", refused: /Another party is still at that table/ },
] as const)("a party over its time, in $locale", ({ locale, said, mark, legend, chip, seat, refused }) => {
  beforeEach(() => useUiStore.setState({ locale }));
  afterEach(() => {
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
  });

  it("is written on its table, in the name a screen reader hears, over the plan and in the card", async () => {
    const { user } = setup(<FloorView venueId="v1" />);
    const node = await screen.findByLabelText(new RegExp(`^Mesa 1 Ana .*${said}$`));
    expect(marks()).toEqual([mark]);
    expect(screen.getByText(legend).parentElement).toHaveTextContent(`${legend}1`);
    expect(screen.getByLabelText(/^Mesa 2 Cris/)).not.toHaveAccessibleName(new RegExp(legend));
    await user.hover(node);
    expect(await within(await screen.findByRole("dialog")).findByText(said)).toBeInTheDocument();
  });

  it("is one press away on the Service screen, in its row and in full", async () => {
    const { user } = setup(<ServiceView venueId="v1" />);
    await user.click(await screen.findByRole("button", { name: chip }));
    const row = await screen.findByRole("button", { name: /^20:00/ });
    expect(row).toHaveTextContent(said);
    expect(screen.queryByRole("button", { name: /^22:00/ })).not.toBeInTheDocument();
    await user.click(row);
    expect(screen.getByRole("heading", { name: "Ana" }).parentElement).toHaveTextContent(said);
  });

  it("is in its row of the Agenda, and no other", async () => {
    setup(<AgendaView venueId="v1" />);
    expect((await screen.findByText(said)).closest("[data-slot=reservation-row]")).toHaveTextContent("Ana");
    expect(screen.getAllByText(said)).toHaveLength(1);
  });

  it("is what seating the next booking answers, from the Agenda", async () => {
    const { user } = setup(<AgendaView venueId="v1" />, {
      "POST /v1/venues/v1/reservations/r2/status": { status: 409, body: { code: "table_occupied", message: "x" } },
    });
    const row = (await screen.findByText("Bo")).closest("[data-slot=reservation-row]") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: /Bo/ }));
    await user.click(await screen.findByRole("menuitem", { name: seat }));
    expect(await screen.findByText(refused)).toBeInTheDocument();
  });

  it("is what seating the next booking answers, from the Service screen", async () => {
    const { user } = setup(<ServiceView venueId="v1" />, {
      "POST /v1/venues/v1/reservations/r2/status": { status: 409, body: { code: "table_occupied", message: "x" } },
    });
    await user.click(await screen.findByRole("button", { name: /^22:00/ }));
    await user.click(screen.getByRole("button", { name: seat }));
    expect(await screen.findByText(refused)).toBeInTheDocument();
  });
});

describe("the words under a table", () => {
  afterEach(() => useUiStore.setState({ locale: "en" }));

  const late = (id: string, posX: number) => ({ id, name: id, seats: 2, shape: "square", posX, posY: 0, occupied: true, partySize: 2, overdueMinutes: 125 });

  it("give way to a shorter text beside another table or at the edge, and never disappear", () => {
    useUiStore.setState({ locale: "es" });
    renderWithApp(<FloorCanvas mode="view" tables={[late("a", 0), late("b", 300), late("c", 370)]} />);
    expect(marks()).toEqual(["+125 min", "+125 min", "+125 min"]);
  });

  it("are not drawn in the editor, nor on a table within its time", () => {
    renderWithApp(<FloorCanvas mode="edit" tables={[late("a", 300)]} />);
    renderWithApp(<FloorCanvas mode="view" tables={[{ ...late("a", 300), overdueMinutes: null }]} />);
    expect(marks()).toEqual([]);
  });
});
