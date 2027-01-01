import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgendaView } from "@/components/agenda/agenda-view";
// As in the app, where a message of an error stays until somebody closes it.
import "@/components/ui/sonner";
import { FloorView } from "@/components/floor/floor-view";
import { NavigationProvider } from "@/components/layout/navigation";
import { translateIn, type Locale, type MessageKey } from "@/i18n";
import type { Reservation } from "@/lib/api";
import { todayIso } from "@/lib/date";
import type { Allergen, Dietary } from "@/lib/dietary";
import { useUiStore } from "@/stores/ui-store";
import { fakeBooking } from "@/test/fake-booking";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse, type RecordedRequest } from "@/test/mock-api";

const PATH = "/v1/venues/v1/reservations/r1";
const MODIFY_PATH = `${PATH}/modify`;

const recorded = (allergens: Allergen[], over: Partial<Dietary> = {}): Dietary => ({
  allergens,
  diets: [],
  note: "",
  consented: true,
  consentVersion: null,
  recordedAt: "2026-11-20T10:00:00Z",
  recordedBy: "Luis",
  ...over,
});

const BOOKING: Reservation = {
  id: "r1",
  venueId: "v1",
  date: todayIso(),
  time: "20:30",
  service: "dinner",
  partySize: 2,
  status: "booked",
  version: 1,
  bookedVia: "staff",
  guest: { name: "Ana", contact: "600", consent: "unknown" },
  rating: null,
  commentary: "",
  tables: ["t1"],
};

/** The words that the owner approved, and their English. */
const SAYS = {
  es: {
    deletionRefused: "No se han borrado las alergias y dietas: la reserva ha cambiado mientras la tenías abierta. Cierra, vuelve a abrirla y repítelo.",
    changeRefused: "No se ha guardado tu cambio de alergias y dietas: la reserva ha cambiado mientras la tenías abierta. Cierra, vuelve a abrirla y repítelo.",
    unsaved: "Alergias y dietas sin guardar:",
    bothRefused: "No se ha guardado nada: la reserva ha cambiado mientras la tenías abierta. Puedes volver a guardar los demás cambios, pero no el de alergias y dietas. Para ese, cierra, vuelve a abrirla y repítelo.",
    question: "20:30, Ana. Se borra esto: Cacahuetes, Leche (incluida la lactosa). Para cuando el cliente retira su permiso o se anotó por error. No se puede deshacer.",
    menuRefused: "No se han borrado las alergias y dietas: la reserva ha cambiado. Mira lo que tiene ahora y, si sigue haciendo falta, bórralas otra vez.",
    savedWithout: "Reserva actualizada, pero sin tu cambio de alergias y dietas. Vuelve a abrirla y repítelo.",
    changedSince: "Tu cambio se guardó, pero la reserva ha cambiado después. Vuelve a abrirla y mira lo que tiene ahora.",
    closedRefused: "No se han borrado las alergias y dietas: la reserva ha cambiado mientras la tenías abierta. Su estado ahora es: Cancelada. Bórralas desde el menú de la reserva, en la agenda.",
  },
  en: {
    deletionRefused: "The allergies and diets were not deleted: this booking changed while you had it open. Close this, open it again and repeat it.",
    changeRefused: "Your change to allergies and diets was not saved: this booking changed while you had it open. Close this, open it again and repeat it.",
    unsaved: "Allergies and diets not saved:",
    bothRefused: "Nothing was saved: this booking changed while you had it open. You can save your other changes again, but not the one to allergies and diets. For that one, close this, open it again and repeat it.",
    question: "20:30, Ana. This will be deleted: Peanuts, Milk (including lactose). For when the guest withdraws permission, or it was recorded by mistake. It cannot be undone.",
    menuRefused: "The allergies and diets were not deleted: this booking changed. Check what it has now and, if it is still needed, delete them again.",
    savedWithout: "Reservation updated, but without your change to allergies and diets. Open it again and repeat it.",
    changedSince: "Your change was saved, but this booking changed afterwards. Open it again and check what it has now.",
    closedRefused: "The allergies and diets were not deleted: this booking changed while you had it open. Its status is now: Cancelled. Delete them from the menu of the booking, in the agenda.",
  },
} as const;
const ES = SAYS.es;

// As main.tsx renders the app.
beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));
afterEach(() => {
  resetApiMocks();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  useUiStore.setState({ locale: "en" });
});

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const say = (key: MessageKey) => translateIn(useUiStore.getState().locale, key);
type User = ReturnType<typeof userEvent.setup>;
/** What happens to a write: it reaches the server and is answered, or its answer is lost, or it never arrives. */
type Fate = "answered" | "lost" | "never";

/** The agenda with one booking, on a server that knows the writes it has taken by their key, as the engine does. */
async function agenda(over: Partial<Reservation> = {}, { locale = "es" as Locale, config = { body: { dietaryEnabled: true, dayChangeTime: "00:00" } } as MockResponse, others = [] as Reservation[], zone = undefined as string | undefined } = {}) {
  useUiStore.setState({ locale });
  const server = fakeBooking({ ...BOOKING, ...over });
  const taken = new Set<string>();
  const api = mockApi({
    ...(zone && { "GET /v1/venues": { body: { venues: [{ id: "v1", name: "La Taberna", timezone: zone, role: "write" }] } } }),
    "GET /v1/venues/v1/config": config,
    "GET /v1/venues/v1/agenda": () => ({ body: { reservations: [server.stored, ...others] } }),
    "GET /v1/venues/v1/tables": { body: { tables: [] } },
    ...server.routes,
    [`POST ${MODIFY_PATH}`]: (req: RecordedRequest) => {
      const key = req.headers["Idempotency-Key"];
      if (taken.has(key)) return { body: server.stored };
      const answer = server.routes[`POST ${MODIFY_PATH}`](req);
      if (!answer.status) taken.add(key);
      return answer;
    },
  });
  const reach = globalThis.fetch;
  const fates: Fate[] = [];
  const net = { offline: false, held: [] as (() => void)[], holding: false, next: (...next: Fate[]) => void fates.push(...next) };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (net.offline) throw new TypeError("Failed to fetch");
    if (init?.method !== "POST") return reach(input, init);
    const fate = fates.shift() ?? "answered";
    if (fate === "never") throw new TypeError("Failed to fetch");
    const answer = await reach(input, init);
    if (net.holding) await new Promise<void>((resolve) => net.held.push(resolve));
    if (fate === "lost") throw new TypeError("Failed to fetch");
    return answer;
  });
  const page = renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <AgendaView venueId="v1" />
    </NavigationProvider>,
  );
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await waitFor(() => expect(rowMenu()).toBeInTheDocument());
  const sent = () => api.calls("POST", MODIFY_PATH).map((r) => r.body as Record<string, any>);
  return { server, api, net, user, page, sent, about: () => sent().filter((body) => "dietary" in body) };
}

const rowMenu = () => document.querySelector<HTMLElement>('[data-row-actions="r1"]')!;
const row = () => within(rowMenu().closest("li")!);
const dialog = () => within(screen.getByRole("dialog"));
const alert = () => dialog().findByRole("alert");
const saveButton = () => dialog().getByRole("button", { name: say("common.save") });
const chip = (code: Allergen) => dialog().getByRole("button", { name: say(`dietary.allergen.${code}`) });
const contact = () => dialog().getByLabelText(say("reservation.contact"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
const ready = () => waitFor(() => expect(saveButton()).not.toHaveAttribute("aria-disabled"));

async function choose(user: User, item: MessageKey) {
  await user.click(rowMenu());
  await user.click(await screen.findByRole("menuitem", { name: say(item) }));
  await screen.findByRole("dialog");
}
async function edit(user: User) {
  await choose(user, "agenda.editDetails");
  const add = dialog().queryByRole("button", { name: say("dietary.add") });
  if (add) await user.click(add);
  await waitFor(() => expect(chip("milk")).toBeInTheDocument());
}
/** Takes an allergy on or off, with the permission of the guest when it is asked for. */
async function mark(user: User, ...codes: Allergen[]) {
  for (const code of codes) await user.click(chip(code));
  const tick = dialog().queryByRole("checkbox");
  if (tick) await user.click(tick);
}
const save = async (user: User) => {
  await user.click(saveButton());
  await wait(20);
};
const confirm = (user: User) => user.click(dialog().getByRole("button", { name: say("dietary.delete") }));

const alertHasFocus = () => document.activeElement === dialog().getByRole("alert");

const PEANUTS = recorded(["peanuts"]);
const BOTH = recorded(["peanuts", "milk"]);

describe("nobody else has touched the booking", () => {
  it("records at the first try, on the version that was opened", async () => {
    const { server, user, sent } = await agenda();
    await edit(user);
    await mark(user, "milk");
    await save(user);
    await closed();
    expect(sent()).toEqual([{ dietary: expect.objectContaining({ allergens: ["milk"], consented: true }), version: 1 }]);
    expect(server.stored.dietary?.allergens).toEqual(["milk"]);
    expect(await screen.findByText("Reserva actualizada")).toBeInTheDocument();
  });

  it("deletes at the first try from the window, on the version that was opened", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    await save(user);
    await closed();
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);
    expect(server.stored.dietary).toBeUndefined();
  });

  it("deletes at the first try from the menu, on the version of the row", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    await confirm(user);
    expect(await screen.findByText("Alergias y dietas borradas")).toBeInTheDocument();
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);
    expect(server.stored.dietary).toBeUndefined();
  });
});

describe("somebody else has changed the booking", () => {
  it("keeps the whole of what they recorded, and tells the other person with what they entered", async () => {
    const { server, user, sent } = await agenda();
    await edit(user);
    await mark(user, "peanuts");
    server.change({ dietary: recorded(["milk"]) });
    await save(user);

    expect((await alert()).textContent).toBe(ES.changeRefused);
    expect(dialog().getByText(ES.unsaved).parentElement).toHaveTextContent("Alérgenos: Cacahuetes");
    expect(server.stored.dietary).toEqual(recorded(["milk"]));
    expect(sent()).toHaveLength(1);
    expect(screen.queryByText("Reserva actualizada")).not.toBeInTheDocument();
  });

  it.each<[string, Partial<Reservation>]>([
    ["the table", { tables: ["t2"] }],
    ["the time", { time: "21:00" }],
    ["the status", { status: "seated" }],
  ])("refuses to record and to delete when it was only %s", async (_, change) => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    server.change(change);
    await save(user);
    expect((await alert()).textContent).toBe(ES.deletionRefused);
    expect(server.stored).toMatchObject({ ...change, dietary: PEANUTS });
    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));

    await edit(user);
    await mark(user, "milk");
    server.change({ partySize: 3 });
    await save(user);
    expect((await alert()).textContent).toBe(ES.changeRefused);
    expect(server.stored.dietary).toEqual(PEANUTS);
    expect(sent()).toHaveLength(2);
  });

  it.each([false, true])("never puts the allergy of one guest on another, however often Save is pressed (with the note too: %s)", async (note) => {
    const { server, user, about } = await agenda();
    await edit(user);
    await mark(user, "milk");
    if (note) await user.type(dialog().getByLabelText(say("reservation.note")), "Terraza");
    server.change({ guest: { name: "Luis", contact: "611", consent: "unknown" } });
    for (let i = 0; i < 5 && screen.queryByRole("dialog"); i++) {
      await save(user);
      await wait(120);
    }
    expect(server.stored.guest.name).toBe("Luis");
    expect(server.stored.dietary).toBeUndefined();
    expect(about()).toHaveLength(1);
  });

  it("deletes nothing that they had just added, from the window", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    server.change({ dietary: BOTH });
    await save(user);
    expect((await alert()).textContent).toBe(ES.deletionRefused);
    expect(dialog().getByText("Alérgenos: Cacahuetes, Leche (incluida la lactosa)")).toBeInTheDocument();
    expect(dialog().queryByText(say("dietary.willDelete"))).not.toBeInTheDocument();
    expect(server.stored.dietary).toEqual(BOTH);
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);
  });

  it.each([false, true])("deletes nothing that they had just added, from the menu (the list behind read again: %s)", async (readAgain) => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    server.change({ dietary: BOTH });
    if (readAgain) {
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      await waitFor(() => expect(rowMenu().closest("li")).toHaveTextContent("Leche"));
    }
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/Se borra esto: Cacahuetes\. /);
    await confirm(user);
    expect(await screen.findByText(ES.menuRefused)).toBeInTheDocument();
    await closed();
    expect(server.stored.dietary).toEqual(BOTH);
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);

    // What it has now is on the row, and the next question names it.
    expect(row().getByText("Alérgenos: Cacahuetes, Leche (incluida la lactosa)")).toBeInTheDocument();
    await choose(user, "dietary.delete");
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(ES.question);
    await wait(550);
    await confirm(user);
    await waitFor(() => expect(server.stored.dietary).toBeUndefined());
  });

  it.each<[string, Partial<Reservation>]>([
    ["the table", { tables: ["t2"] }],
    ["the time", { time: "21:00" }],
    ["a no-show that was undone", { status: "booked" }],
  ])("refuses to delete from the menu when it was only %s", async (_, change) => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    server.change(change);
    await choose(user, "dietary.delete");
    await confirm(user);
    expect(await screen.findByText(ES.menuRefused)).toBeInTheDocument();
    expect(server.stored.dietary).toEqual(PEANUTS);
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);
  });

  it("goes on the version that the window read when it was opened from the floor plan", async () => {
    const server = fakeBooking({ ...BOOKING, status: "seated", version: 4 });
    const table = { id: "t1", name: "Mesa 1", seats: 2, zone: "", shape: "round", posX: 0, posY: 0, rotation: 0, occupied: true, reservationId: "r1", guestName: "Ana", partySize: 2 };
    useUiStore.setState({ locale: "es" });
    const api = mockApi({
      "GET /v1/venues/v1/config": { body: { dietaryEnabled: true, dayChangeTime: "00:00" } },
      "GET /v1/venues/v1/floor": { body: { tables: [table] } },
      "GET /v1/venues/v1/floor-items": { body: { items: [] } },
      ...server.routes,
    });
    renderWithApp(
      <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
        <FloorView venueId="v1" />
      </NavigationProvider>,
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    act(() => screen.queryByRole("button", { name: /^Mesa 1/ })?.focus());
    (await screen.findByRole("button", { name: /^Mesa 1/ })).focus();
    await user.keyboard("{Enter}");
    const record = await screen.findByRole("button", { name: say("dietary.shortcut.record") });
    server.change({ partySize: 3 });
    await user.click(record);
    await waitFor(() => expect(chip("milk")).toBeEnabled());
    await wait(550);
    await mark(user, "milk");
    server.change({ dietary: PEANUTS });
    await save(user);
    expect((await alert()).textContent).toBe(ES.changeRefused);
    expect(api.calls("POST", MODIFY_PATH).map((req) => (req.body as { version: number }).version)).toEqual([5]);
    expect(server.stored.dietary).toEqual(PEANUTS);
  });

  it("does not repeat by itself a deletion that went with another change", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    await user.type(contact(), "1");
    server.change({ dietary: BOTH });
    await save(user);
    expect((await alert()).textContent).toBe(ES.bothRefused);
    expect(sent()).toHaveLength(1);
    expect(server.stored).toMatchObject({ dietary: BOTH, guest: { contact: "600" } });

    await save(user);
    expect((await alert()).textContent).toBe(ES.deletionRefused);
    expect(sent()[1]).toEqual({ guest: { contact: "6001" }, version: 2 });
    expect(server.stored).toMatchObject({ dietary: BOTH, guest: { contact: "6001" } });
    expect(await screen.findByText("Reserva actualizada")).toBeInTheDocument();
    expect(screen.queryByText(ES.savedWithout)).not.toBeInTheDocument();
  });

  it("saves both when the person closes, opens it again and repeats", async () => {
    const { server, user } = await agenda();
    await edit(user);
    await mark(user, "peanuts");
    server.change({ dietary: recorded(["milk"]) });
    await save(user);
    await alert();
    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    await closed();

    await edit(user);
    expect(chip("milk")).toHaveAttribute("aria-pressed", "true");
    expect(chip("peanuts")).toHaveAttribute("aria-pressed", "false");
    await mark(user, "peanuts");
    await save(user);
    await closed();
    expect(server.stored.dietary?.allergens).toEqual(["peanuts", "milk"]);
  });

  it("does not take for seen what the window reads again after the refusal of another change", async () => {
    const { server, user, sent } = await agenda();
    await edit(user);
    await user.type(contact(), "1");
    server.change({ commentary: "Terraza" });
    await save(user);
    expect(await alert()).toHaveTextContent(/^No se ha guardado: esta reserva ha cambiado/);

    await mark(user, "milk");
    await save(user);
    expect((await alert()).textContent).toBe(ES.bothRefused);
    expect(sent()[1].version).toBe(1);
    expect(server.stored.dietary).toBeUndefined();
  });

  it.each([
    ["the deletion of what they have already deleted", PEANUTS, undefined, ["peanuts"], "Las alergias y dietas anotadas se han borrado mientras tenías esto abierto."],
    ["what they have recorded too", undefined, recorded(["milk"]), ["milk"], "No se ha guardado: esta reserva ha cambiado mientras la tenías abierta. Revísala y vuelve a guardar."],
  ] as const)("does not call unsaved %s", async (_, before, after, codes, text) => {
    const { server, user } = await agenda({ dietary: before });
    await edit(user);
    await mark(user, ...codes);
    server.change({ dietary: after });
    await save(user);
    expect((await alert()).textContent).toBe(text);
    expect(dialog().queryByText(ES.unsaved)).not.toBeInTheDocument();
    expect(server.stored.dietary).toEqual(after);
  });

  it("says from the menu that they are deleted when somebody else has already deleted them", async () => {
    const { server, user } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    server.change({ dietary: undefined });
    await confirm(user);
    expect(await screen.findByText("Alergias y dietas borradas")).toBeInTheDocument();
    expect(screen.queryByText(ES.menuRefused)).not.toBeInTheDocument();
    await closed();
  });

  it("names the booking and the allergies when the window was closed before the refusal came", async () => {
    const { server, net, user } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    server.change({ dietary: BOTH });
    net.holding = true;
    await user.click(saveButton());
    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    await closed();
    net.holding = false;
    await act(async () => net.held.splice(0).forEach((go) => go()));
    expect((await screen.findByText(ES.deletionRefused)).closest("[data-sonner-toast]")).toHaveTextContent("Ana · 20:30");
    expect(server.stored.dietary).toEqual(BOTH);
  });
});

describe("A opens a booking with peanuts, B adds milk, and A takes the peanuts off and saves", () => {
  it.each<[string, boolean]>([
    ["alone", false],
    ["with a note", true],
  ])("leaves both recorded, and says so, %s", async (_, note) => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await edit(user);
    server.change({ dietary: BOTH });
    await mark(user, "peanuts");
    if (note) await user.type(dialog().getByLabelText(say("reservation.note")), "Terraza");
    await save(user);
    await wait(100);

    expect(server.stored).toMatchObject({ dietary: BOTH, commentary: "", version: 2 });
    expect(sent()).toEqual([{ dietary: null, version: 1, ...(note && { commentary: "Terraza" }) }]);
    expect((await alert()).textContent).toBe(note ? ES.bothRefused : ES.deletionRefused);
    expect(dialog().getByText("Alérgenos: Cacahuetes, Leche (incluida la lactosa)")).toBeInTheDocument();
    expect(screen.queryByText("Reserva actualizada")).not.toBeInTheDocument();
    expect(screen.queryByText("Alergias y dietas borradas")).not.toBeInTheDocument();
  });
});

describe("after a refusal, in the same window", () => {
  const GESTURES: [string, (user: User) => Promise<unknown>][] = [
    ["two taps", async (user) => {
      await user.pointer({ keys: "[TouchA]", target: saveButton() });
      await user.pointer({ keys: "[TouchA]", target: saveButton() });
    }],
    ["a tap after a while", async (user) => {
      await wait(700);
      await user.pointer({ keys: "[TouchA]", target: saveButton() });
    }],
    ["Enter on Save", async (user) => { act(() => saveButton().focus()); await user.keyboard("{Enter}{Enter}"); }],
    ["the space bar on Save", async (user) => { act(() => saveButton().focus()); await user.keyboard("  "); }],
    ["Enter in a field", async (user) => { act(() => contact().focus()); await user.keyboard("{Enter}"); }],
    ["a screen reader", async () => {
      await wait(600);
      act(() => saveButton().click());
    }],
    ["the form sent directly", async () => fireEvent.submit(screen.getByRole("dialog").querySelector("form")!)],
    ["a press on every allergy", async (user) => {
      for (const code of ["peanuts", "milk", "eggs"] as const) await user.click(chip(code));
      await user.click(saveButton());
    }],
  ];
  const CHANGES: [string, Dietary | undefined, Allergen][] = [["a deletion", PEANUTS, "peanuts"], ["an allergy", undefined, "eggs"]];

  it.each(CHANGES.flatMap(([change, before, code]) => GESTURES.map(([how, press]) => ({ change, how, before, code, press }))))(
    "sends no allergy with $how, after $change",
    async ({ before, code, press }) => {
      const { server, user, about } = await agenda({ dietary: before });
      await edit(user);
      await mark(user, code);
      server.change({ dietary: BOTH });
      await save(user);
      await alert();
      await ready();
      for (let i = 0; i < 2; i++) {
        await press(user);
        await wait(30);
      }
      expect(about()).toHaveLength(1);
      expect(server.stored.dietary).toEqual(BOTH);
      // It still says so: nothing else was left to save, and nothing has closed it.
      expect(await alert()).toBeInTheDocument();

      await user.type(contact(), "1");
      await save(user);
      expect((await alert()).textContent).toBe(before ? ES.deletionRefused : ES.changeRefused);
      expect(about()).toHaveLength(1);
      expect(server.stored).toMatchObject({ dietary: BOTH, guest: { contact: "6001" } });
    },
  );

  async function refused() {
    const page = await agenda({ dietary: PEANUTS });
    await edit(page.user);
    await mark(page.user, "peanuts");
    page.server.change({ dietary: BOTH });
    await save(page.user);
    await alert();
    return page;
  }
  const beside = (user: User) => user.pointer({ keys: "[TouchA]", target: document.querySelector("[data-slot=dialog-overlay]")! });

  it("stays when the person touches outside it, before and after they save something else", async () => {
    const { server, net, user } = await refused();
    await beside(user);
    await wait(50);
    expect(await alert()).toBeInTheDocument();

    await user.type(contact(), "1");
    server.change({ partySize: 3 });
    net.holding = true;
    await user.click(saveButton());
    await beside(user);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes when the person touches outside it and nothing was refused", async () => {
    const { user } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await beside(user);
    await closed();
  });

  const LEAVE: [string, (user: User) => Promise<void>][] = [
    ["Cancel", (user) => user.click(dialog().getByRole("button", { name: say("common.cancel") }))],
    ["the cross", (user) => user.click(dialog().getByRole("button", { name: say("common.close") }))],
    ["Escape", (user) => user.keyboard("{Escape}")],
  ];
  const field = (key: MessageKey) => dialog().getByLabelText(say(key));
  const ENTERED: [string, (user: User) => Promise<void>, () => void][] = [
    ["a name", (user) => user.type(field("reservation.guestName"), " B"), () => expect(field("reservation.guestName")).toHaveValue("Ana B")],
    ["a contact", (user) => user.type(contact(), "1"), () => expect(contact()).toHaveValue("6001")],
    ["a note", (user) => user.type(field("reservation.note"), "Terraza"), () => expect(field("reservation.note")).toHaveValue("Terraza")],
    ["an allergy", (user) => user.click(chip("eggs")), () => expect(chip("eggs")).toHaveAttribute("aria-pressed", "true")],
    ["a deletion", (user) => user.click(chip("peanuts")), () => expect(chip("peanuts")).toHaveAttribute("aria-pressed", "false")],
  ];

  it.each(ENTERED)("stays when the person touches outside it with %s not saved", async (_, enter, kept) => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await enter(user);
    await beside(user);
    await wait(50);
    kept();
    expect(sent()).toEqual([]);
    expect(server.stored.version).toBe(1);
  });

  it("closes when the person touches outside it and has taken back what was entered", async () => {
    const { user } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await user.type(contact(), "1{Backspace}");
    await user.click(chip("eggs"));
    await user.click(chip("eggs"));
    await beside(user);
    await closed();
  });

  it.each(LEAVE)("closes with %s, and throws away what was entered", async (_, close) => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await user.type(contact(), "1");
    await close(user);
    await closed();
    await edit(user);
    expect(contact()).toHaveValue("600");
    expect(sent()).toEqual([]);
    expect(server.stored.version).toBe(1);
  });

  it.each(LEAVE)("closes with %s", async (_, close) => {
    const { user } = await refused();
    await close(user);
    await closed();
  });

  it("still cannot change them when the booking cannot be read again, and says so", async () => {
    const { server, net, user, about } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    server.change({ dietary: BOTH });
    const reach = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method && String(input).endsWith("/r1")) throw new TypeError("Failed to fetch");
      return reach(input, init);
    });
    await save(user);
    expect((await alert()).textContent).toBe(ES.deletionRefused);
    await save(user);
    expect(about()).toHaveLength(1);
    expect(server.stored.dietary).toEqual(BOTH);
    expect(net.held).toEqual([]);
  });

  it("offers no deletion once the booking is closed, whichever comes first", async () => {
    const { server, user, about } = await refused();
    server.change({ status: "cancelled" });
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(contact()).toBeDisabled());
    expect((await alert()).textContent).toBe(ES.closedRefused);
    expect(dialog().queryByRole("button", { name: say("dietary.delete") })).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    await user.click(saveButton());
    expect(about()).toHaveLength(1);
    expect(server.stored.dietary).toEqual(BOTH);
  });
});

/** Allergies that the window no longer takes, with the rest of it on, come with the reason and what to do about it. */
function explained() {
  if (!screen.queryByRole("dialog") || !dialog().queryByLabelText(say("reservation.contact"))) return;
  if ((contact() as HTMLInputElement).matches(":disabled")) return;
  const control = dialog().queryByRole("button", { name: say("dietary.add") }) ?? chip("milk");
  const why = dialog().queryAllByText(say("dietary.conflict.windowOff"));
  expect(why, control.matches(":disabled") ? "they are off" : "they are on").toHaveLength(control.matches(":disabled") ? 1 : 0);
}

describe("a window that no longer takes allergies says so, and what to do", () => {
  const hear = async () => {
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await wait(50);
  };
  type Page = Awaited<ReturnType<typeof agenda>>;
  const noShowAndBack = async ({ server }: Page, change: Partial<Reservation> = {}) => {
    server.change({ status: "no_show" });
    await hear();
    server.change({ status: "booked", ...change });
    await hear();
  };
  const refusedDeletion = async (page: Page) => {
    await edit(page.user);
    await mark(page.user, "peanuts");
    page.server.change({ dietary: BOTH });
    await save(page.user);
    await alert();
  };

  it.each<[string, Dietary | undefined, (page: Page) => Promise<unknown>, string?]>([
    ["both recorded the same allergy", undefined, async ({ server, user }) => {
      await edit(user);
      await mark(user, "eggs");
      server.change({ dietary: recorded(["eggs"]) });
      await save(user);
    }],
    ["both deleted them", PEANUTS, async ({ server, user }) => {
      await edit(user);
      await mark(user, "peanuts");
      server.change({ dietary: undefined });
      await save(user);
    }],
    ["a refusal, and a no-show undone for another guest", PEANUTS, async (page) => {
      await refusedDeletion(page);
      await noShowAndBack(page, { guest: { name: "Luis", contact: "611", consent: "unknown" } });
    }],
    ["a refusal, somebody else deletes them, and a no-show undone", PEANUTS, async (page) => {
      await refusedDeletion(page);
      page.server.change({ dietary: undefined });
      await noShowAndBack(page);
    }],
    ["a refusal, with what was entered in sight", PEANUTS, refusedDeletion, ES.deletionRefused],
    ["a refusal with the contact too", undefined, async ({ server, user }) => {
      await edit(user);
      await mark(user, "eggs");
      await user.type(contact(), "1");
      server.change({ dietary: BOTH });
      await save(user);
    }, ES.changeRefused],
  ])("%s", async (_, before, run, unsaved) => {
    const page = await agenda({ dietary: before });
    await run(page);
    const why = await dialog().findByText(say("dietary.conflict.windowOff"));
    explained();
    expect(contact()).toBeEnabled();
    expect(why).toBeVisible();

    // What it says is true: something else can be saved, and the booking opened again takes them.
    await saveContact(page);
    // What was refused and is not saved keeps the window open.
    if (unsaved) {
      expect((await alert()).textContent).toBe(unsaved);
      explained();
      await page.user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    }
    await closed();
    const stored = page.server.stored.dietary?.allergens ?? [];
    await edit(page.user);
    explained();
    await mark(page.user, "fish");
    await save(page.user);
    await closed();
    expect([...(page.server.stored.dietary?.allergens ?? [])].sort()).toEqual([...stored, "fish"].sort());
  });

  const saveContact = async ({ user }: Page) => {
    await user.type(contact(), "9");
    await wait(550);
    await save(user);
  };

  it("does not say it of a cancelled booking, which cannot be opened again", async () => {
    const page = await agenda({ dietary: PEANUTS });
    await refusedDeletion(page);
    page.server.change({ status: "cancelled" });
    await hear();
    expect(contact()).toBeDisabled();
    expect(dialog().queryByText(say("dietary.conflict.windowOff"))).not.toBeInTheDocument();
  });
});

describe("after a refusal, a no-show that is marked and undone", () => {
  const hear = async () => {
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await wait(50);
  };

  it.each([false, true])("does not give the window its allergies back, and still says why (with the contact too: %s)", async (withContact) => {
    const { server, user, about } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    if (withContact) await user.type(contact(), "1");
    server.change({ dietary: BOTH });
    await save(user);
    await alert();
    server.change({ status: "no_show" });
    await hear();
    expect(contact()).toBeDisabled();
    server.change({ status: "booked" });
    await hear();

    expect(contact()).toBeEnabled();
    expect((await alert()).textContent).toBe(withContact ? ES.bothRefused : ES.deletionRefused);
    expect(chip("peanuts")).toBeDisabled();
    await wait(550);
    await save(user);
    expect(about()).toHaveLength(1);
    expect(server.stored).toMatchObject({ dietary: BOTH, guest: { contact: withContact ? "6001" : "600" } });
  });
});

describe("a booking that somebody else closes while it is open here", () => {
  const hear = async () => {
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await wait(50);
  };
  /** The question over the window. The window is out of reach while it is open, so it is the only dialog. */
  const question = () => screen.getByRole("dialog");
  const ask = async (user: User) => {
    await user.click(dialog().getByRole("button", { name: say("dietary.delete") }));
    await screen.findByRole("dialog", { name: say("dietary.deleteTitle") });
  };
  /** What the window says that the booking has, under its own heading. */
  const now = () => dialog().getByText("Alergias y dietas guardadas ahora:").parentElement;
  const PEANUTS_AND_MILK = "Alérgenos: Cacahuetes, Leche (incluida la lactosa)";
  const LABEL: Record<string, string> = { cancelled: "Cancelada", no_show: "No se presentó" };

  const withdrawn = (status: string) =>
    `Se han borrado las alergias y dietas. Los demás cambios no se han guardado. El estado de esta reserva ahora es: ${LABEL[status]}.`;

  describe.each(["cancelled", "no_show"])("%s", (status) => {
    async function shut(change: Partial<Reservation> = {}) {
      const page = await agenda({ dietary: PEANUTS });
      await edit(page.user);
      page.server.change({ status, ...change });
      await hear();
      expect(contact()).toBeDisabled();
      return page;
    }

    it("deletes what the question names when the allergies are the ones it opened with", async () => {
      const { server, user, sent } = await shut();
      await ask(user);
      expect(question()).toHaveAccessibleDescription(/^20:30, Ana\. Se borra esto: Cacahuetes\. /);
      await confirm(user);
      await closed();
      expect(await screen.findByText("Alergias y dietas borradas")).toBeInTheDocument();
      expect(sent()).toEqual([{ dietary: null, version: 2 }]);
      expect(server.stored.dietary).toBeUndefined();
    });

    it("names and deletes the new ones when they changed before the fields went off", async () => {
      const { server, user, sent } = await shut({ dietary: BOTH });
      expect(chip("milk")).toHaveAttribute("aria-pressed", "true");
      await ask(user);
      expect(question()).toHaveAccessibleDescription(/Se borra esto: Cacahuetes, Leche \(incluida la lactosa\)\. /);
      await confirm(user);
      await closed();
      expect(sent()).toEqual([{ dietary: null, version: 2 }]);
      expect(server.stored.dietary).toBeUndefined();
    });

    it("says who recorded them only when it is cancelled", async () => {
      const { user } = await shut();
      await ask(user);
      expect(/Lo anotó Luis, 20 de noviembre de 2026/.test(question().textContent ?? "")).toBe(status === "cancelled");
    });

    it("deletes nothing when they changed just before the yes, shows the new ones, and sends no other", async () => {
      const { server, user, sent } = await shut();
      await ask(user);
      server.change({ dietary: BOTH });
      await confirm(user);
      expect((await alert()).textContent).toBe(ES.closedRefused.replace("Cancelada", LABEL[status]));
      expect(chip("peanuts")).toHaveAttribute("aria-pressed", "true");
      expect(chip("milk")).toHaveAttribute("aria-pressed", "true");
      expect(dialog().queryByRole("button", { name: say("dietary.delete") })).not.toBeInTheDocument();
      expect(sent()).toEqual([{ dietary: null, version: 2 }]);
      expect(server.stored.dietary).toEqual(BOTH);
      expect(screen.queryByText("Alergias y dietas borradas")).not.toBeInTheDocument();
    });

    it("takes no yes to a question about the ones before, and names the new ones when it is asked again", async () => {
      const { server, user, sent } = await shut();
      await ask(user);
      server.change({ dietary: BOTH });
      await hear();
      expect(await screen.findByText("Esta pregunta ya no se puede contestar")).toBeInTheDocument();
      expect(within(question()).queryByRole("button", { name: say("dietary.delete") })).not.toBeInTheDocument();
      await user.click(within(question()).getByRole("button", { name: say("layout.confirm.keep") }));
      await waitFor(() => expect(contact()).toBeInTheDocument());
      expect(sent()).toEqual([]);

      await wait(550);
      await ask(user);
      expect(question()).toHaveAccessibleDescription(/Se borra esto: Cacahuetes, Leche \(incluida la lactosa\)\. /);
      await confirm(user);
      await waitFor(() => expect(server.stored.dietary).toBeUndefined());
      expect(sent()).toEqual([{ dietary: null, version: 3 }]);
    });

    it("does not carry over to others a deletion that was entered before the fields went off", async () => {
      const { server, user, sent } = await agenda({ dietary: PEANUTS });
      await edit(user);
      await mark(user, "peanuts");
      await user.type(dialog().getByLabelText(say("reservation.note")), "Terraza");
      server.change({ status, dietary: BOTH });
      await hear();
      expect(saveButton()).toBeDisabled();
      expect(await alert()).toHaveTextContent(/^No se ha guardado: .* Esto ya no se puede guardar\.$/);
      expect(now()).toHaveTextContent(PEANUTS_AND_MILK);
      await ask(user);
      expect(question()).toHaveAccessibleDescription(/Se borra esto: Cacahuetes, Leche \(incluida la lactosa\)\. /);
      await confirm(user);
      await waitFor(() => expect(dialog().getByRole("alert")).toHaveTextContent(withdrawn(status)));
      expect(dialog().getByLabelText(say("reservation.note"))).toHaveValue("Terraza");
      expect(sent()).toEqual([{ dietary: null, version: 2 }]);
      expect(server.stored).toMatchObject({ commentary: "", version: 3 });
    });

    it.each([false, true])("says that they are deleted when somebody else did it just before the yes (with a note too: %s)", async (note) => {
      const { server, user } = await agenda({ dietary: PEANUTS });
      await edit(user);
      if (note) await user.type(dialog().getByLabelText(say("reservation.note")), "Terraza");
      server.change({ status });
      await hear();
      await ask(user);
      server.change({ dietary: undefined });
      await confirm(user);
      if (note) {
        await waitFor(() => expect(dialog().getByRole("alert")).toHaveTextContent(withdrawn(status)));
        expect(dialog().getByLabelText(say("reservation.note"))).toHaveValue("Terraza");
        expect(screen.queryByText("Alergias y dietas borradas")).not.toBeInTheDocument();
      } else {
        await closed();
        expect(await screen.findByText("Alergias y dietas borradas")).toBeInTheDocument();
      }
      expect(server.stored.version).toBe(3);
    });

    it("shows what the booking has beside an allergy that was entered and not saved", async () => {
      const { server, user } = await agenda({ dietary: PEANUTS });
      await edit(user);
      await mark(user, "eggs");
      server.change({ status });
      await hear();
      expect(chip("eggs")).toHaveAttribute("aria-pressed", "true");
      expect(now()).toHaveTextContent("Alérgenos: Cacahuetes");
    });

    it("deletes on the version it read when it was Save that found the booking closed", async () => {
      const { server, user, sent } = await agenda({ dietary: PEANUTS });
      await edit(user);
      await user.type(contact(), "1");
      server.change({ status, dietary: BOTH });
      await save(user);
      await alert();
      await ask(user);
      expect(question()).toHaveAccessibleDescription(/Se borra esto: Cacahuetes, Leche \(incluida la lactosa\)\. /);
      await confirm(user);
      await waitFor(() => expect(server.stored.dietary).toBeUndefined());
      expect(sent()[1]).toEqual({ dietary: null, version: 2 });
    });
  });

  describe("and a no-show that is undone", () => {
    async function undone(change: Partial<Reservation> = {}) {
      const page = await agenda({ dietary: PEANUTS });
      await edit(page.user);
      page.server.change({ status: "no_show" });
      await hear();
      page.server.change({ status: "booked", ...change });
      await hear();
      expect(contact()).toBeEnabled();
      await wait(550);
      return page;
    }

    it.each([
      ["the ones it opened with", {}, ["peanuts"]],
      ["others", { dietary: BOTH }, ["peanuts", "milk"]],
    ] as const)("deletes %s, which it shows", async (_, change, codes) => {
      const { server, user, sent } = await undone(change);
      for (const code of codes) expect(chip(code)).toHaveAttribute("aria-pressed", "true");
      await mark(user, ...codes);
      await save(user);
      await closed();
      expect(sent()).toEqual([{ dietary: null, version: 3 }]);
      expect(server.stored.dietary).toBeUndefined();
    });

    it("deletes nothing when they changed just before Save, and shows the new ones", async () => {
      const { server, user, sent } = await undone();
      await mark(user, "peanuts");
      server.change({ dietary: BOTH });
      await save(user);
      expect((await alert()).textContent).toBe(ES.deletionRefused);
      expect(now()).toHaveTextContent(PEANUTS_AND_MILK);
      expect(sent()).toEqual([{ dietary: null, version: 3 }]);
      expect(server.stored.dietary).toEqual(BOTH);
    });
  });
});

describe("a write that is cut", () => {
  const nothingSaid = () => {
    expect(screen.queryByText("Reserva actualizada")).not.toBeInTheDocument();
    expect(screen.queryByText("Alergias y dietas borradas")).not.toBeInTheDocument();
  };
  /** The network is back, and nobody touches anything. */
  async function back(net: { offline: boolean }) {
    net.offline = false;
    act(() => onlineManager.setOnline(true));
    await wait(100);
  }

  it("fails at once from the menu with no network, and does not leave by itself later", async () => {
    const { server, net, user, sent } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    net.offline = true;
    act(() => onlineManager.setOnline(false));
    await confirm(user);
    expect(await screen.findByText("No se pudieron borrar las alergias y dietas.")).toBeInTheDocument();
    server.change({ dietary: BOTH });
    await back(net);
    expect(sent()).toEqual([]);
    expect(server.stored.dietary).toEqual(BOTH);
    nothingSaid();
  });

  it("says that they are deleted only when they are, from the menu with no network and then repeated", async () => {
    const { server, net, user, sent } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    net.offline = true;
    act(() => onlineManager.setOnline(false));
    await confirm(user);
    expect(await screen.findByText("No se pudieron borrar las alergias y dietas.")).toBeInTheDocument();
    nothingSaid();
    await back(net);
    expect(server.stored.dietary).toEqual(PEANUTS);
    nothingSaid();

    await confirm(user);
    expect(await screen.findByText("Alergias y dietas borradas")).toBeInTheDocument();
    expect(server.stored.dietary).toBeUndefined();
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);
  });

  it("does not leave by itself later either when the server was out of reach", async () => {
    const { server, net, user, sent } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    net.next("never");
    await confirm(user);
    expect(await screen.findByText("No se pudieron borrar las alergias y dietas.")).toBeInTheDocument();
    server.change({ dietary: BOTH });
    await wait(100);
    expect(sent()).toEqual([]);
    expect(server.stored.dietary).toEqual(BOTH);
    nothingSaid();
  });

  it("does not delete what somebody recorded after a deletion whose answer was lost, when the contact goes with it", async () => {
    const { server, net, user } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    net.next("lost");
    await save(user);
    await ready();
    server.change({ dietary: recorded(["peanuts"], { recordedBy: "Eva" }) });
    await user.type(contact(), "1");
    for (let i = 0; i < 3 && screen.queryByRole("dialog"); i++) await save(user);
    expect(server.stored).toMatchObject({ dietary: { allergens: ["peanuts"], recordedBy: "Eva" }, guest: { contact: "6001" } });
  });

  it.each(["dietary.delete", "agenda.editDetails"] as const)("takes nothing away with no network and a reload, from %s", async (from) => {
    const { server, net, user, page, sent } = await agenda({ dietary: PEANUTS });
    if (from === "dietary.delete") await choose(user, from);
    else {
      await edit(user);
      await mark(user, "peanuts");
    }
    net.offline = true;
    act(() => onlineManager.setOnline(false));
    if (from === "dietary.delete") await confirm(user);
    else await save(user);
    await wait(30);
    nothingSaid();
    page.unmount();
    server.change({ dietary: BOTH });
    await back(net);
    expect(sent()).toEqual([]);
    expect(server.stored.dietary).toEqual(BOTH);
  });

  it("does not delete from the menu, when it is repeated, what was recorded after a deletion whose answer was lost", async () => {
    const { server, net, user } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    net.next("lost");
    await confirm(user);
    await waitFor(() => expect(server.stored.dietary).toBeUndefined());
    server.change({ dietary: recorded(["milk"]) });
    await waitFor(() => expect(dialog().getByRole("button", { name: say("dietary.delete") })).toBeEnabled());
    await confirm(user);
    expect(await screen.findByText(ES.menuRefused)).toBeInTheDocument();
    expect(server.stored.dietary?.allergens).toEqual(["milk"]);
    nothingSaid();
  });

  /** Milk is recorded here and saved, its answer is lost, and Luis deletes it: the guest has withdrawn permission. */
  async function deletedSince() {
    const page = await agenda();
    await edit(page.user);
    await mark(page.user, "milk");
    page.net.next("lost");
    await save(page.user);
    await ready();
    expect(page.server.stored.dietary?.allergens).toEqual(["milk"]);
    page.server.change({ dietary: undefined });
    return page;
  }

  it("does not bring back what somebody deleted since, nor say that it is updated, when the same is saved again", async () => {
    const { server, user, api } = await deletedSince();
    await save(user);
    await closed();
    expect(await screen.findByText(ES.changedSince)).toBeInTheDocument();
    expect(server.stored.dietary).toBeUndefined();
    nothingSaid();
    expect(new Set(api.calls("POST", MODIFY_PATH).map((r) => r.headers["Idempotency-Key"])).size).toBe(1);
  });

  it.each<[string, (user: User) => Promise<unknown>, string]>([
    ["the contact", (user) => user.type(contact(), "1"), "6001"],
    ["another allergy", (user) => user.click(chip("eggs")), "600"],
  ])("does not bring it back either when %s is entered before", async (_, enter, stored) => {
    const { server, user } = await deletedSince();
    await enter(user);
    for (let i = 0; i < 3; i++) await save(user);
    expect(server.stored.dietary).toBeUndefined();
    expect(server.stored.guest.contact).toBe(stored);
    // "Updated" is only said of the contact, with the window open to say that the allergies are not saved.
    expect((await alert()).textContent).toBe(ES.changeRefused);
    expect(dialog().getByText(ES.unsaved)).toBeInTheDocument();
    if (stored === "600") nothingSaid();
  });

  it("does not delete again what somebody recorded since, when the same deletion is saved again", async () => {
    const { server, net, user } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    net.next("lost");
    await save(user);
    await ready();
    server.change({ dietary: recorded(["milk"]) });
    await save(user);
    await closed();
    expect(await screen.findByText(ES.changedSince)).toBeInTheDocument();
    expect(server.stored.dietary?.allergens).toEqual(["milk"]);
    nothingSaid();
  });

  it.each<[string, Allergen]>([
    ["others", "milk"],
    ["the same again", "peanuts"],
  ])("does not say that it is updated when the booking is closed after somebody recorded %s", async (_, code) => {
    const { server, net, user } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    await user.type(contact(), "1");
    net.next("lost");
    await save(user);
    await ready();
    server.change({ dietary: recorded([code]) });
    server.change({ status: "cancelled" });
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(contact()).toBeDisabled());
    expect(screen.getByText(/^No sabemos si se ha guardado: Ana · 20:30/)).toBeInTheDocument();
    expect(server.stored.dietary?.allergens).toEqual([code]);
    nothingSaid();
  });

  it("says that it is updated when what was saved is still there", async () => {
    const { server, net, user } = await agenda();
    await edit(user);
    await mark(user, "milk");
    net.next("lost");
    await save(user);
    await ready();
    server.change({ partySize: 3 });
    await save(user);
    await closed();
    expect(await screen.findByText("Reserva actualizada")).toBeInTheDocument();
    expect(server.stored.dietary?.allergens).toEqual(["milk"]);
  });

  it("does not put an old answer over a newer one", async () => {
    const { server, net, user } = await agenda();
    await edit(user);
    await mark(user, "peanuts");
    net.holding = true;
    await user.click(saveButton());
    await waitFor(() => expect(net.held).toHaveLength(1));
    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    await closed();
    server.change({ dietary: recorded(["milk"]) });
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(row().getByText("Alérgenos: Leche (incluida la lactosa)")).toBeInTheDocument());
    await edit(user);
    await act(async () => net.held.splice(0).forEach((go) => go()));
    await wait(50);
    expect(row().getByText("Alérgenos: Leche (incluida la lactosa)")).toBeInTheDocument();
    expect(chip("milk")).toHaveAttribute("aria-pressed", "true");
    expect(chip("peanuts")).toHaveAttribute("aria-pressed", "false");
  });
});

describe("a save whose answer was lost, repeated in the window that stays open", () => {
  const text = (key: MessageKey) => () => dialog().getByLabelText<HTMLInputElement>(say(key));
  const list = (key: MessageKey) => () => dialog().getByRole("combobox", { name: say(key) });
  const type = (key: MessageKey, typed: string) => (user: User) => user.type(text(key)(), typed);
  const pick = (key: MessageKey, option: MessageKey | "5") => async (user: User) => {
    await user.click(list(key)());
    await user.click(await screen.findByRole("option", { name: option === "5" ? option : say(option) }));
  };
  const guest = (now: Reservation, change: Partial<Reservation["guest"]>) => ({ guest: { ...now.guest, ...change } });
  /** What is entered here, how the other person writes the field, what they write and what the window opened with. */
  const DETAILS: [string, (user: User) => Promise<void>, () => HTMLElement, (now: Reservation, as: "theirs" | "opened") => Partial<Reservation>, Record<"theirs" | "opened", string>][] = [
    ["the note", type("reservation.note", "Mesa junto a la ventana"), text("reservation.note"),
      (_, as) => ({ commentary: as === "theirs" ? "Trona para el niño" : "" }), { theirs: "Trona para el niño", opened: "" }],
    ["the name", type("reservation.guestName", " Ruiz"), text("reservation.guestName"),
      (now, as) => guest(now, { name: as === "theirs" ? "Ana Gil" : "Ana" }), { theirs: "Ana Gil", opened: "Ana" }],
    ["the contact", type("reservation.contact", "1"), text("reservation.contact"),
      (now, as) => guest(now, { contact: as === "theirs" ? "611" : "600" }), { theirs: "611", opened: "600" }],
    ["the contact permission", pick("reservation.contactConsent", "common.consent.granted"), list("reservation.contactConsent"),
      (now, as) => guest(now, { consent: as === "theirs" ? "denied" : "unknown" }), { theirs: "common.consent.denied", opened: "common.consent.unknown" }],
    ["the rating", pick("reservation.edit.rating", "5"), list("reservation.edit.rating"),
      (_, as) => ({ rating: as === "theirs" ? 2 : null }), { theirs: "2", opened: "reservation.edit.noRating" }],
  ];

  it.each(DETAILS.flatMap(([what, enter, field, write, shows]) => (["theirs", "opened"] as const).map((as) => ({ what, enter, field, write, shows: shows[as], as }))))(
    "does not write over $what that somebody else has changed since ($as)",
    async ({ enter, field, write, shows, as }) => {
      const { server, net, user, sent } = await agenda({ dietary: PEANUTS });
      await edit(user);
      server.change({ dietary: BOTH });
      await mark(user, "eggs");
      await enter(user);
      await save(user);
      expect((await alert()).textContent).toBe(ES.bothRefused);

      net.next("lost");
      const before = server.stored;
      await save(user);
      await ready();
      expect(server.stored.version).toBe(before.version + 1);
      server.change(write(server.stored, as));
      const theirs = server.stored;

      await save(user);
      expect((await alert()).textContent).toBe(ES.changeRefused);
      expect(dialog().getByText(ES.unsaved).parentElement).toHaveTextContent(say("dietary.allergen.eggs"));
      const shown = field();
      // Soft: what is stored in the end is looked at too.
      if (shown.matches("input, textarea")) expect.soft(shown).toHaveValue(shows);
      else expect.soft(shown.textContent).toBe(shows.includes(".") ? say(shows as MessageKey) : shows);
      expect(server.stored).toBe(theirs);

      const sends = sent().length;
      for (let i = 0; i < 2; i++) await save(user);
      expect(server.stored).toEqual(theirs);
      expect(sent()).toHaveLength(sends);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    },
  );
});

describe("anything at all, in any order", () => {
  /** The same numbers every time, so that a failure can be seen again by its seed. */
  const random = (seed: number) => {
    let state = seed * 7919;
    return () => (state = (state * 48271) % 2147483647) / 2147483647;
  };

  it.each(Array.from({ length: 24 }, (_, i) => i + 1))("changes allergies only on the booking that was opened, and none after a refusal (%i)", async (seed) => {
    const next = random(seed);
    const one = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
    const { server, api, net, user } = await agenda({ dietary: next() < 0.6 ? PEANUTS : undefined });
    const send = globalThis.fetch;
    let refused = false;
    const broken: string[] = [];
    const opened = server.stored.version;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.method === "POST" ? JSON.parse(String(init.body)) : {};
      const [before, had] = [server.stored, "dietary" in body];
      if (had && refused) broken.push("sent after a refusal");
      if (had && body.version !== opened) broken.push(`sent on version ${body.version}`);
      try {
        const answer = await send(input, init);
        refused ||= had && answer.status === 409;
        return answer;
      } finally {
        if (had && server.stored !== before && before.version !== opened) broken.push("written on a booking that had changed");
      }
    });
    await edit(user);
    await mark(user, one(["peanuts", "milk"]));
    let last = server.stored.dietary;
    const acts: Record<string, () => Promise<unknown> | void> = {
      theirs: () => server.change({ dietary: (last = one([undefined, recorded(["milk"]), recorded(["fish", "peanuts"])])) }),
      moved: () => server.change({ tables: [one(["t2", "t3"])] }),
      cut: () => net.next(one(["lost", "never"])),
      save: () => save(user),
      enter: async () => { act(() => contact().focus()); await user.keyboard("{Enter}{Enter}"); },
      sent: async () => void fireEvent.submit(screen.getByRole("dialog").querySelector("form")!),
      phone: () => user.type(contact(), "1"),
      allergy: () => mark(user, one(["eggs", "milk", "peanuts"])),
      beside: () => (refused ? user.pointer({ keys: "[TouchA]", target: document.querySelector("[data-slot=dialog-overlay]")! }) : undefined),
    };
    for (let i = 0; i < 14 && screen.queryByRole("dialog"); i++) {
      const what = one(["theirs", "moved", "cut", "save", "save", "save", "enter", "sent", "phone", "allergy", "beside"]);
      const mine = api.calls("POST", MODIFY_PATH).length;
      await acts[what]();
      await wait(15);
      explained();
      if (refused) expect(server.stored.dietary, `${what}, ${api.calls("POST", MODIFY_PATH).length - mine} sent`).toEqual(last);
      else last = server.stored.dietary;
    }
    expect(broken).toEqual([]);
  }, 15_000);
});

describe("the question of the menu", () => {
  // The day and the hours are the ones of the venue. It is 0:30 there, and still the day before on a computer in UTC.
  const described = async (over: Partial<Reservation>, locale: Locale = "es") => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-27T23:30:00Z") });
    const { user } = await agenda({ date: "2026-11-28", ...over }, { locale, zone: "Europe/Madrid" });
    await choose(user, "dietary.delete");
    return screen.getByRole("dialog");
  };
  afterEach(() => void vi.useRealTimers());

  it.each([
    ["es", "Luis", "Lo anotó Luis, 20 de noviembre de 2026 a las 11:00."],
    ["es", "key_ec9bb1937b67", "Lo anotó un programa conectado, 20 de noviembre de 2026 a las 11:00."],
    ["es", null, "Anotado: 20 de noviembre de 2026 a las 11:00."],
    ["en", "Luis", "Recorded by Luis, November 20, 2026 at 11:00."],
    ["en", "key_ec9bb1937b67", "Recorded by a connected program, November 20, 2026 at 11:00."],
    ["en", null, "Recorded: November 20, 2026 at 11:00."],
  ] as const)("says who recorded them and when, for a cancelled booking (%s, %s)", async (locale, recordedBy, text) => {
    const asked = await described({ status: "cancelled", dietary: recorded(["milk"], { recordedBy }) }, locale);
    expect(within(asked).getByText(text)).toBeInTheDocument();
    expect(asked).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(asked).not.toHaveTextContent("key_");
  });

  it.each(["booked", "seated", "attended", "no_show"])("names nobody for a %s one", async (status) => {
    expect(await described({ status, dietary: PEANUTS })).not.toHaveTextContent("Luis");
  });

  it("names the diets and the detail too", async () => {
    const asked = await described({ dietary: recorded(["milk"], { diets: ["vegan"], note: "sin cebolla" }) });
    expect(asked).toHaveAccessibleDescription(/Se borra esto: Leche \(incluida la lactosa\), Vegana, sin cebolla\. Para cuando/);
  });

  it("of another booking is neither off nor closed by the answer to the one before", async () => {
    const eva = { ...BOOKING, id: "r2", time: "21:30", guest: { ...BOOKING.guest, name: "Eva" }, dietary: recorded(["milk"]) };
    const { net, user } = await agenda({ dietary: PEANUTS }, { others: [eva] });
    await choose(user, "dietary.delete");
    net.holding = true;
    await confirm(user);
    await user.keyboard("{Escape}");
    await closed();
    await user.click(document.querySelector('[data-row-actions="r2"]')!);
    await user.click(await screen.findByRole("menuitem", { name: say("dietary.delete") }));
    expect(dialog().getByRole("button", { name: say("dietary.delete") })).toBeEnabled();
    await act(async () => net.held.splice(0).forEach((go) => go()));
    await wait(50);
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/^21:30, Eva\./);
  });
});

/** Saves, and closes the window before the answer comes. */
async function late({ net, user }: Pick<Awaited<ReturnType<typeof agenda>>, "net" | "user">, leave = () => user.click(dialog().getByRole("button", { name: say("common.cancel") }))) {
  net.holding = true;
  await user.click(saveButton());
  await waitFor(() => expect(net.held).toHaveLength(1));
  await leave();
  await closed();
  net.holding = false;
  await act(async () => net.held.splice(0).forEach((go) => go()));
  await wait(20);
}

describe("the message that asks to open the booking again", () => {
  const LUIS: Reservation = { ...BOOKING, id: "r2", time: "21:30", guest: { ...BOOKING.guest, name: "Luis" }, commentary: "" };
  /** Saves the contact without the allergies, which are refused, and closes the window before the answer comes. */
  async function savedWithout() {
    const page = await agenda({ dietary: PEANUTS }, { others: [LUIS] });
    await again(page);
    return page;
  }
  async function again({ server, net, user }: Page, typed = "1") {
    await edit(user);
    await mark(user, "eggs");
    await user.type(contact(), typed);
    server.change({ partySize: server.stored.partySize + 1 });
    await save(user);
    await alert();
    await late({ net, user });
  }
  type Page = Awaited<ReturnType<typeof agenda>>;
  const still = () => {
    const message = screen.getAllByText(ES.savedWithout)[0].closest("li");
    expect(message).toHaveTextContent("Ana · 20:30");
    // A message that is on its way out is still in the page for a moment.
    expect(message).toHaveAttribute("data-removed", "false");
  };

  it("stays while the same booking is opened again, closed without saving and saved", async () => {
    const { server, user } = await savedWithout();
    await edit(user);
    still();
    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    await closed();
    still();
    await edit(user);
    await mark(user, "eggs");
    await save(user);
    await closed();
    expect(server.stored.dietary?.allergens).toEqual(["eggs", "peanuts"]);
    still();
  });

  it("stays while another booking is open, and after it", async () => {
    const { user } = await savedWithout();
    await user.click(document.querySelector('[data-row-actions="r2"]')!);
    await user.click(await screen.findByRole("menuitem", { name: say("agenda.editDetails") }));
    await screen.findByRole("dialog");
    still();
    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    await closed();
    still();
  });

  it("is said again when it happens again", async () => {
    const page = await savedWithout();
    await again(page, "2");
    expect(page.server.stored.guest.contact).toBe("60012");
    await waitFor(() => expect(screen.getAllByText(ES.savedWithout)).toHaveLength(2));
  });

  it("comes when another window is already open, and leaves it as it was", async () => {
    const { server, net, user } = await agenda({ dietary: PEANUTS }, { others: [LUIS] });
    await edit(user);
    await mark(user, "eggs");
    await user.type(contact(), "1");
    server.change({ partySize: 3 });
    await save(user);
    await alert();
    net.holding = true;
    await user.click(saveButton());
    await waitFor(() => expect(net.held).toHaveLength(1));
    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    await closed();
    await user.click(document.querySelector('[data-row-actions="r2"]')!);
    await user.click(await screen.findByRole("menuitem", { name: say("agenda.editDetails") }));
    await screen.findByRole("dialog");
    await user.type(contact(), "9");
    await act(async () => net.held.splice(0).forEach((go) => go()));
    expect(await screen.findByText(ES.savedWithout)).toBeInTheDocument();
    still();
    expect(contact()).toHaveValue("6009");
    expect(contact()).toHaveFocus();
  });

  it("stays after a deletion from the menu is refused, with the booking open again", async () => {
    const { server, user } = await agenda({ dietary: PEANUTS });
    await choose(user, "dietary.delete");
    server.change({ dietary: BOTH });
    await confirm(user);
    await screen.findByText(ES.menuRefused);
    await closed();
    await edit(user);
    expect(screen.getByText(ES.menuRefused).closest("li")).toHaveAttribute("data-removed", "false");
  });
});

describe.each(["es", "en"] as const)("a message about allergies with no window to say it in, in %s", (locale) => {
  type Page = Awaited<ReturnType<typeof agenda>>;
  const words = SAYS[locale];
  const other = {
    es: { unsaved: "No se ha guardado: esta reserva ha cambiado mientras la tenías abierta.", withdrawn: "Se han borrado las alergias y dietas. Los demás cambios no se han guardado. El estado de esta reserva ahora es: Cancelada." },
    en: { unsaved: "Not saved: this booking changed while you had it open.", withdrawn: "The allergies and diets were deleted. Your other changes were not saved. The status of this booking is now: Cancelled." },
  }[locale];
  const refusedLate = async (page: Page, code: Allergen, typed = "") => {
    await edit(page.user);
    await mark(page.user, code);
    if (typed) await page.user.type(contact(), typed);
    page.server.change({ partySize: 3 });
    await late(page);
  };
  const MESSAGES: [string, string, (page: Page) => Promise<void>][] = [
    ["saved without the allergies", words.savedWithout, async (page) => {
      await edit(page.user);
      await mark(page.user, "eggs");
      await page.user.type(contact(), "1");
      page.server.change({ partySize: 3 });
      await save(page.user);
      await alert();
      await late(page);
    }],
    ["a refused change", words.changeRefused, (page) => refusedLate(page, "eggs")],
    ["a refused deletion", words.deletionRefused, (page) => refusedLate(page, "peanuts")],
    ["a refusal with other changes", other.unsaved, (page) => refusedLate(page, "eggs", "1")],
    ["a save that was changed afterwards", words.changedSince, async ({ server, net, user }) => {
      await edit(user);
      await mark(user, "peanuts");
      net.next("lost");
      await save(user);
      await ready();
      server.change({ dietary: recorded(["milk"]) });
      await save(user);
    }],
    ["a deletion, with other changes not saved", other.withdrawn, async ({ server, net, user }) => {
      await edit(user);
      await user.type(contact(), "1");
      server.change({ status: "cancelled" });
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      await waitFor(() => expect(contact()).toBeDisabled());
      await user.click(dialog().getByRole("button", { name: say("dietary.delete") }));
      await waitFor(() => expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(2));
      await wait(550);
      net.holding = true;
      await user.click(screen.getAllByRole("button", { name: say("dietary.delete") }).at(-1)!);
      await waitFor(() => expect(net.held).toHaveLength(1));
      await waitFor(() => expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1));
      await user.keyboard("{Escape}");
      await closed();
      await act(async () => net.held.splice(0).forEach((go) => go()));
    }],
    ["a deletion refused from the menu", words.menuRefused, async ({ server, user }) => {
      await choose(user, "dietary.delete");
      server.change({ dietary: BOTH });
      await confirm(user);
    }],
  ];
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());

  it.each(MESSAGES)("stays at the right, also on a tablet, when nobody closes it: %s", async (_, text, happen) => {
    const page = await agenda({ dietary: PEANUTS }, { locale });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(min-width: 760px)", query, addEventListener() {}, removeEventListener() {} }));
    await happen(page);
    await screen.findByText(text);
    await closed();
    await act(async () => vi.advanceTimersByTime(60_000));
    await wait(50);
    const message = screen.getByText(text).closest("li")!;
    expect(message).toHaveAttribute("data-removed", "false");
    expect(message).toHaveAttribute("data-x-position", "right");
    expect(message).toHaveTextContent("Ana · 20:30");
  });

  it("stays beside another one", async () => {
    const page = await agenda({ dietary: PEANUTS }, { locale });
    await MESSAGES[0][2](page);
    await MESSAGES.at(-1)![2](page);
    await screen.findByText(words.menuRefused);
    await act(async () => vi.advanceTimersByTime(60_000));
    for (const text of [words.savedWithout, words.menuRefused]) expect(screen.getByText(text).closest("li")).toHaveAttribute("data-removed", "false");
  });
});

describe("with the settings of the venue unread", () => {
  it("deletes from the window what is recorded", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS }, { config: { status: 500 } });
    await edit(user);
    await mark(user, "peanuts");
    expect(dialog().getByText(say("dietary.willDelete"))).toBeInTheDocument();
    await save(user);
    await closed();
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);
    expect(server.stored.dietary).toBeUndefined();
  }, 10_000);

  it("changes from the window what is recorded", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS }, { config: { status: 500 } });
    await edit(user);
    await mark(user, "milk");
    await save(user);
    await closed();
    expect(sent()).toEqual([{ dietary: expect.objectContaining({ allergens: ["peanuts", "milk"], consented: true }), version: 1 }]);
    expect(server.stored.dietary?.allergens).toEqual(["peanuts", "milk"]);
  }, 10_000);
});

describe("the messages that say what is missing", () => {
  /** A minute with nobody touching anything. A message that goes by itself lasts a few seconds. */
  const minute = async () => {
    await act(async () => vi.advanceTimersByTime(60_000));
    await wait(50);
  };
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());

  it("stays in the window when a save went through without the allergies", async () => {
    const { server, user } = await agenda({ dietary: PEANUTS });
    await edit(user);
    await mark(user, "peanuts");
    await user.type(contact(), "1");
    server.change({ dietary: BOTH });
    await save(user);
    await alert();
    await save(user);
    expect((await alert()).textContent).toBe(ES.deletionRefused);
    expect(await screen.findByText("Reserva actualizada")).toBeInTheDocument();
    await minute();
    expect((await alert()).textContent).toBe(ES.deletionRefused);
    expect(screen.queryByText("Reserva actualizada")).not.toBeInTheDocument();
  });

  it("stays when the booking changed after a save, and an ordinary one does not", async () => {
    const { server, net, user } = await agenda();
    await edit(user);
    await mark(user, "milk");
    net.next("lost");
    await save(user);
    await ready();
    server.change({ dietary: undefined });
    await save(user);
    expect(await screen.findByText(ES.changedSince)).toBeInTheDocument();
    await closed();

    await edit(user);
    await user.type(contact(), "1");
    await save(user);
    expect(await screen.findByText("Reserva actualizada")).toBeInTheDocument();
    await minute();
    expect(screen.queryByText("Reserva actualizada")).not.toBeInTheDocument();
    expect(screen.getByText(ES.changedSince)).toBeInTheDocument();
  });
});

describe.each(["es", "en"] as const)("the approved words, in %s", (locale) => {
  const words = SAYS[locale];

  it("of a change that is refused, and of one that is saved without the allergies", async () => {
    const { server, user } = await agenda({}, { locale });
    await edit(user);
    await mark(user, "milk");
    server.change({ partySize: 3 });
    await save(user);
    expect((await alert()).textContent).toBe(words.changeRefused);
    expect(dialog().getByText(words.unsaved)).toBeInTheDocument();
    await user.type(contact(), "1");
    server.change({ partySize: 4 });
    await save(user);
    expect((await alert()).textContent).toBe(words.bothRefused);
    await save(user);
    expect((await alert()).textContent).toBe(words.changeRefused);
    expect(dialog().getByText(words.unsaved)).toBeInTheDocument();
    expect(await screen.findByText(say("reservation.edit.done"))).toBeInTheDocument();
    expect(server.stored.guest.contact).toBe("6001");
    expect(server.stored.dietary).toBeUndefined();
  });

  it("of what was not saved, which stays in the window until it is opened again and repeated", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS }, { locale });
    await edit(user);
    await mark(user, "eggs");
    await user.type(contact(), "1");
    server.change({ dietary: BOTH });
    await save(user);
    expect((await alert()).textContent).toBe(words.bothRefused);
    await save(user);
    expect((await alert()).textContent).toBe(words.changeRefused);
    expect(alertHasFocus()).toBe(true);
    expect(dialog().getByText(words.unsaved).parentElement).toHaveTextContent(say("dietary.allergen.eggs"));
    expect(dialog().getByText(say("reservation.conflict.dietaryStored")).parentElement).toHaveTextContent(say("dietary.allergen.milk"));
    explained();

    // Save again writes nothing, and neither does a touch outside.
    await save(user);
    await user.pointer({ keys: "[TouchA]", target: document.querySelector("[data-slot=dialog-overlay]")! });
    await wait(50);
    expect((await alert()).textContent).toBe(words.changeRefused);
    expect(sent()).toHaveLength(2);
    expect(server.stored).toMatchObject({ dietary: BOTH, guest: { contact: "6001" }, version: 3 });

    await user.click(dialog().getByRole("button", { name: say("common.cancel") }));
    await closed();
    await edit(user);
    await mark(user, "eggs");
    await save(user);
    await closed();
    expect([...server.stored.dietary!.allergens].sort()).toEqual(["eggs", "milk", "peanuts"]);
    expect(server.stored.guest.contact).toBe("6001");
  });

  it("of a deletion that is refused in the window", async () => {
    const { server, user } = await agenda({ dietary: PEANUTS }, { locale });
    await edit(user);
    await mark(user, "peanuts");
    server.change({ partySize: 3 });
    await save(user);
    expect((await alert()).textContent).toBe(words.deletionRefused);
  });

  it("of a deletion that finds the booking cancelled, with no other way to delete in the window", async () => {
    const { server, user, sent } = await agenda({ dietary: PEANUTS }, { locale });
    await edit(user);
    await mark(user, "peanuts");
    server.change({ status: "cancelled" });
    await save(user);
    expect((await alert()).textContent).toBe(words.closedRefused);
    expect(dialog().queryByRole("button", { name: say("dietary.delete") })).not.toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(sent()).toEqual([{ dietary: null, version: 1 }]);
    expect(server.stored.dietary).toEqual(PEANUTS);
  });

  it("of the menu, its question and its refusal", async () => {
    const { server, user } = await agenda({ dietary: BOTH }, { locale });
    await choose(user, "dietary.delete");
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(words.question);
    server.change({ partySize: 3 });
    await confirm(user);
    expect(await screen.findByText(words.menuRefused)).toBeInTheDocument();
    expect(server.stored.dietary).toEqual(BOTH);
  });

  it("of a save that was kept and changed afterwards", async () => {
    const { server, net, user } = await agenda({}, { locale });
    await edit(user);
    await mark(user, "milk");
    net.next("lost");
    await save(user);
    await ready();
    server.change({ dietary: undefined });
    await save(user);
    expect(await screen.findByText(words.changedSince)).toBeInTheDocument();
  });
});
