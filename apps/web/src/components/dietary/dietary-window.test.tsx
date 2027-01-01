import { act, cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FloorView } from "@/components/floor/floor-view";
import { NavigationProvider } from "@/components/layout/navigation";
import { WaitlistView } from "@/components/waitlist/waitlist-view";
import type { Reservation } from "@/lib/api";
import type { Dietary } from "@/lib/dietary";
import { fakeBooking } from "@/test/fake-booking";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";

const RECORD = /^(Record allergies or diets|Edit allergies and diets)$/;
const LOADING = "Loading reservation";
const FAILED = "Could not load the reservation.";
const NIGHT = "2026-11-20";

const recorded = (...allergens: Dietary["allergens"]): Dietary => ({ allergens, diets: [], note: "", consented: true, recordedAt: "", recordedBy: null, consentVersion: null });

function booking(id: string, name: string, table: string, over: Partial<Reservation> = {}): Reservation {
  return {
    id,
    venueId: "v1",
    date: NIGHT,
    time: "21:00",
    service: "dinner",
    partySize: 2,
    status: "seated",
    version: 1,
    bookedVia: "staff",
    guest: { name, contact: `${name.toLowerCase()}@example.com`, consent: "unknown" },
    commentary: "",
    tables: [table],
    ...over,
  };
}

/** One read of a booking that is on its way. It answers with what was stored when it was asked, or with `now`. */
interface HeldRead {
  id: string;
  answer: (now?: Reservation) => Promise<void>;
  fail: (status: number, code: string) => Promise<void>;
  cut: () => Promise<void>;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Screen = "the floor plan" | "the waitlist";
const SCREENS: Screen[] = ["the floor plan", "the waitlist"];

function setup(where: Screen, ana: Partial<Reservation> = {}) {
  const guests = {
    Ana: { server: fakeBooking(booking("r1", "Ana", "t1", ana)), table: "t1", entry: "w1" },
    Luis: { server: fakeBooking(booking("r2", "Luis", "t2")), table: "t2", entry: "w2" },
  };
  const room = {
    waiting: Object.entries(guests).map(([guestName, g]) => ({ id: g.entry, venueId: "v1", partySize: 2, zone: "", guestName, guestContact: "", status: "waiting", reservationId: null, createdAt: new Date().toISOString() })),
    tables: Object.entries(guests).map(([guestName, g], i) => ({ id: g.table, name: `Table ${i + 1}`, seats: 2, zone: "", shape: "round", posX: i * 200, posY: 0, rotation: 0, occupied: true, reservationId: g.server.stored.id, guestName, partySize: 2 })),
  };
  const api = mockApi({
    "GET /v1/venues/v1/config": { body: { dietaryEnabled: true } },
    "GET /v1/venues/v1/floor": () => ({ body: { tables: room.tables } }),
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    "GET /v1/venues/v1/tables": { body: { tables: room.tables } },
    "GET /v1/venues/v1/waitlist": () => ({ body: { entries: room.waiting } }),
    ...Object.fromEntries(
      Object.values(guests).map((g) => [
        `POST /v1/venues/v1/waitlist/${g.entry}/seat`,
        () => {
          room.waiting = room.waiting.filter((e) => e.id !== g.entry);
          return { body: g.server.stored };
        },
      ]),
    ),
    ...guests.Ana.server.routes,
    ...guests.Luis.server.routes,
  });

  const reach = globalThis.fetch;
  const net = { slow: false };
  const reads: HeldRead[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const id = /\/reservations\/(r\d)$/.exec(String(input))?.[1];
    if (!net.slow || !id || init?.method) return reach(input, init);
    const then = await (await reach(input, init)).json();
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      const settle = (what: () => void) => act(async () => what());
      reads.push({
        id,
        answer: (now) => settle(() => resolve(json(now ?? then))),
        fail: (status, code) => settle(() => resolve(json({ code }, status))),
        cut: () => settle(() => reject(new TypeError("Failed to fetch"))),
      });
    });
  });

  const { queryClient } = renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      {where === "the floor plan" ? <FloorView venueId="v1" /> : <WaitlistView venueId="v1" />}
    </NavigationProvider>,
  );
  const user = userEvent.setup();
  type Name = keyof typeof guests;

  /** Brings up the button that records the allergies of `name`, with the network answering. */
  async function offer(name: Name) {
    net.slow = false;
    if (where === "the floor plan") {
      // Waited for by label and text: a search by role goes over the whole screen, and is repeated until the card opens.
      const label = `Reservation for ${name}`;
      if (!screen.queryByLabelText(label)) await user.hover(await screen.findByLabelText(new RegExp(`^Table \\d ${name}`)));
      const card = await screen.findByLabelText(label);
      expect(card).toHaveAttribute("role", "dialog");
      const button = await within(card).findByText(RECORD);
      expect(button).toBe(within(card).getByRole("button", { name: RECORD }));
      return button;
    }
    if (room.waiting.some((e) => e.guestName === name)) {
      await user.click(within((await screen.findByText(name)).closest("li")!).getByRole("button", { name: "Seat" }));
      await screen.findByText(`You seated ${name}.`);
    }
    return screen.findByRole("button", { name: RECORD });
  }

  /** Presses that button. The read that it asks for is held, and is the last of `reads`. */
  async function press(name: Name) {
    const button = await offer(name);
    net.slow = true;
    const before = reads.length;
    await user.click(button);
    await waitFor(() => expect(reads.length).toBe(before + 1));
    return reads[before];
  }

  return { api, user, reads, press, offer, room, net, queryClient, ana: guests.Ana.server, luis: guests.Luis.server };
}

type User = ReturnType<typeof userEvent.setup>;
const theWindow = () => screen.queryByRole("dialog", { name: /allergies/i });
const inWindow = () => within(screen.getByRole("dialog", { name: /allergies/i }));
const chip = (name: string) => inWindow().getByRole("button", { name });
const field = (label: string) => inWindow().getByLabelText<HTMLInputElement>(label);
const save = () => chip("Save");
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
const overlay = () => document.querySelector("[data-slot=dialog-overlay]")!;

async function closeWith(user: User, how: string) {
  if (how === "Escape") await user.keyboard("{Escape}");
  else await user.click(chip(how));
  await waitFor(() => expect(theWindow()).not.toBeInTheDocument());
}

/** Waits for the fields to take what is typed. */
const ready = () => waitFor(() => expect(chip("Peanuts")).toBeEnabled());

async function record(user: User, allergen: string) {
  await user.click(chip(allergen));
  await user.click(inWindow().getByRole("checkbox"));
}

// As main.tsx renders the app.
beforeAll(async () => {
  configure({ reactStrictMode: true });
  // The first drawing of a screen is several times slower than the others. Here it is no part of the time of a test.
  setup("the floor plan");
  await screen.findByLabelText(/^Table 1 Ana/);
  cleanup();
  resetApiMocks();
});
afterAll(() => configure({ reactStrictMode: false }));
afterEach(() => {
  resetApiMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe.each(SCREENS)("the allergy window of %s", (where) => {
  describe("while its booking is being read", () => {
    it("is open from the press, on the guest, with its fields off", async () => {
      const { press } = setup(where);
      await press("Ana");

      expect(theWindow()).toHaveAccessibleDescription(/^Update the details recorded for Ana\./);
      expect(inWindow().getByText("2 guests · Table 1 · 21:00")).toBeInTheDocument();
      expect(inWindow().getByRole("status")).toHaveTextContent(LOADING);
      expect(theWindow()).toHaveFocus();
      expect(save()).toBeDisabled();
      expect(chip("Cancel")).toBeEnabled();
      expect(chip("Close")).toBeEnabled();
    });

    it("takes nothing that is typed until its booking comes, and then takes it", async () => {
      const { user, press } = setup(where);
      const read = await press("Ana");
      // Looked up once: each search by role goes over the whole screen.
      const [peanuts, name] = [chip("Peanuts"), field("Guest name")];

      const typist = userEvent.setup({ pointerEventsCheck: 0 });
      await typist.click(peanuts);
      await typist.type(name, "x");
      expect(peanuts).toBeDisabled();
      expect(peanuts).toHaveAttribute("aria-pressed", "false");
      expect(name).toHaveValue("Ana");

      await read.answer();
      await waitFor(() => expect(peanuts).toBeEnabled());
      expect(inWindow().queryByText(LOADING)).not.toBeInTheDocument();
      expect(save()).toBeEnabled();
      await user.click(peanuts);
      expect(peanuts).toHaveAttribute("aria-pressed", "true");
      expect(chip("Peanuts")).toBe(peanuts);
    });

    it("moves the focus to the first allergy when it comes, unless the person has moved it", async () => {
      const { user, press } = setup(where);
      const read = await press("Ana");
      const focus = vi.spyOn(HTMLElement.prototype, "focus");
      await read.answer();
      await waitFor(() => expect(chip("Cereals containing gluten")).toHaveFocus());
      // The person may have scrolled down to Cancel, and the window must not move under the finger.
      const to = focus.mock.contexts.indexOf(chip("Cereals containing gluten"));
      expect(focus.mock.calls[to]).toEqual([{ preventScroll: true }]);
      focus.mockRestore();
      await closeWith(user, "Escape");

      const again = await press("Ana");
      act(() => chip("Cancel").focus());
      await again.answer();
      await ready();
      expect(chip("Cancel")).toHaveFocus();
    });

    it("keeps Tab going round Cancel and Close", async () => {
      const { user, press } = setup(where);
      await press("Ana");
      const seen: (string | null)[] = [];
      for (let i = 0; i < 4; i++) {
        await user.tab();
        seen.push(document.activeElement!.textContent);
      }
      expect(seen).toEqual(["Cancel", "Close", "Cancel", "Close"]);
    });

    it.each(["Escape", "Cancel", "Close"])("is dropped by %s: the read that comes later opens and changes nothing", async (how) => {
      const { user, press } = setup(where);
      const read = await press("Ana");
      await closeWith(user, how);

      await read.answer();
      await settled();
      expect(theWindow()).not.toBeInTheDocument();
    });

    it.each([
      ["seated", { status: "seated" }, undefined],
      ["cancelled", { status: "cancelled" }, "This booking can no longer be edited. Its status is now: Cancelled."],
    ])("shows a booking that somebody else has %s", async (_, change, said) => {
      const { ana, press } = setup(where, { status: "booked" });
      const read = await press("Ana");
      ana.change({ ...change, dietary: recorded("milk") });
      await read.answer(ana.stored);

      await waitFor(() => expect(inWindow().queryByText(LOADING)).not.toBeInTheDocument());
      expect(chip("Milk (including lactose)")).toHaveAttribute("aria-pressed", "true");
      if (said) {
        expect(inWindow().getByRole("alert")).toHaveTextContent(said);
        expect(save()).toBeDisabled();
      } else {
        expect(inWindow().queryByRole("alert")).not.toBeInTheDocument();
        expect(save()).toBeEnabled();
      }
    });

    it("shows the guest that somebody else has put in the booking, and saves to it", async () => {
      const { ana, press, user } = setup(where, { dietary: recorded("eggs") });
      const read = await press("Ana");
      ana.change({ guest: { name: "Marta", contact: "marta@example.com", consent: "unknown" }, dietary: undefined, partySize: 4, tables: ["t1", "t2"], time: "21:30" });
      await read.answer(ana.stored);
      await ready();

      expect(theWindow()).toHaveAccessibleDescription(/^Update the details recorded for Marta\./);
      expect(inWindow().getByText("4 guests · Table 1, Table 2 · 21:30")).toBeInTheDocument();
      expect(field("Guest name")).toHaveValue("Marta");
      expect(field("Contact")).toHaveValue("marta@example.com");
      expect(chip("Eggs")).toHaveAttribute("aria-pressed", "false");
      await record(user, "Peanuts");
      await user.click(save());
      await waitFor(() => expect(theWindow()).not.toBeInTheDocument());
      expect(ana.stored).toMatchObject({ guest: { name: "Marta" }, dietary: { allergens: ["peanuts"] } });
    });
  });

  describe("with two guests", () => {
    it.each([
      ["Ana's read comes first", ["r1", "r2"]],
      ["Luis's read comes first", ["r2", "r1"]],
    ])("stays on Luis and saves to Luis when %s", async (_, order) => {
      const { ana, luis, user, reads, press } = setup(where);
      await press("Ana");
      await closeWith(user, "Escape");
      await press("Luis");
      const before = ana.stored;

      for (const id of order) {
        await reads.find((r) => r.id === id)!.answer();
        expect(theWindow()).toHaveAccessibleDescription(/^Update the details recorded for Luis\./);
        expect(field("Guest name")).toHaveValue("Luis");
      }
      await ready();
      await user.type(field("Guest name"), " Prado");
      await user.type(field("Contact"), "x");
      await record(user, "Peanuts");
      await user.click(save());

      await waitFor(() => expect(theWindow()).not.toBeInTheDocument());
      expect(luis.stored).toMatchObject({ guest: { name: "Luis Prado", contact: "luis@example.comx" }, dietary: { allergens: ["peanuts"] } });
      expect(ana.stored).toBe(before);
    });

    it("keeps what was entered for Luis when Ana's read comes last", async () => {
      const { ana, luis, user, press } = setup(where);
      const late = await press("Ana");
      await closeWith(user, "Cancel");
      await (await press("Luis")).answer();
      await ready();
      await record(user, "Peanuts");
      const before = ana.stored;

      await late.answer();
      await settled();
      expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
      await user.click(save());
      await waitFor(() => expect(luis.stored.dietary?.allergens).toEqual(["peanuts"]));
      expect(ana.stored).toBe(before);
    });
  });

  describe("closed and opened again on the same guest", () => {
    it("waits for the read of this opening, whatever the first one says", async () => {
      const { ana, user, press } = setup(where);
      const first = await press("Ana");
      await closeWith(user, "Escape");
      ana.change({ dietary: recorded("milk") });
      const second = await press("Ana");

      await first.answer();
      await settled();
      expect(inWindow().getByRole("status")).toHaveTextContent(LOADING);
      expect(save()).toBeDisabled();
      await second.answer();
      await ready();
      expect(chip("Milk (including lactose)")).toHaveAttribute("aria-pressed", "true");
    });

    it.each(["answers", "fails"])("keeps what was entered when the first read %s last", async (how) => {
      const { ana, user, press } = setup(where);
      const first = await press("Ana");
      await closeWith(user, "Escape");
      await (await press("Ana")).answer();
      await ready();
      await record(user, "Peanuts");
      await user.type(field("Note"), "By the window");

      if (how === "answers") await first.answer();
      else await first.cut();
      await settled();
      expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
      expect(field("Note")).toHaveValue("By the window");
      await user.click(save());
      await waitFor(() => expect(ana.stored).toMatchObject({ commentary: "By the window", dietary: { allergens: ["peanuts"] } }));
    });
  });

  describe("on a double press", () => {
    const START = Date.parse("2026-11-20T20:30:00");
    /** The clock stands still between calls, so no test depends on how fast it runs. */
    const at = (ms: number) => vi.setSystemTime(START + ms);
    beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }));

    it.each([
      ["a finger", "[TouchA]"],
      ["a mouse", "[MouseLeft]"],
    ])("opens once and stays open when the second press of %s lands outside it, and a later one closes it", async (_, keys) => {
      const { user, reads, press } = setup(where);
      const read = await press("Ana");
      // The page takes the press of an overlay from the next task on.
      await settled();
      at(150);
      await user.pointer({ keys, target: overlay() });
      await settled();
      expect(theWindow()).toBeInTheDocument();
      await read.answer();
      await ready();
      expect(theWindow()).toBeInTheDocument();
      expect(reads).toHaveLength(1);

      at(700);
      await user.pointer({ keys, target: overlay() });
      await waitFor(() => expect(theWindow()).not.toBeInTheDocument());
    });

    it.each(["Cancel", "Close", "Peanuts"])("stays open and marks nothing when a finger's second tap lands on %s", async (name) => {
      const { user, press } = setup(where);
      await (await press("Ana")).answer();
      await ready();
      at(150);
      await user.pointer({ keys: "[TouchA]", target: chip(name) });
      await settled();
      expect(theWindow()).toBeInTheDocument();
      expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "false");
    });

    it("takes a tap as soon as the booking comes, also when it changes what the window says", async () => {
      const { ana, user, press } = setup(where);
      const read = await press("Ana");
      ana.change({ guest: { name: "Luis" }, time: "22:00", partySize: 4 });
      at(5_000);
      await read.answer(ana.stored);
      await ready();
      expect(theWindow()).toHaveAccessibleDescription(/for Luis\. 4 guests · Table 1 · 22:00$/);
      at(5_100);
      await user.pointer({ keys: "[TouchA]", target: chip("Peanuts") });
      expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
      await user.pointer({ keys: "[TouchA]", target: chip("Cancel") });
      await waitFor(() => expect(theWindow()).not.toBeInTheDocument());
    });

    it("marks and closes nothing when a key is pressed again as the booking comes", async () => {
      const { user, press } = setup(where);
      const read = await press("Ana");
      at(150);
      await user.keyboard("{Enter}");
      await read.answer();
      await waitFor(() => expect(chip("Cereals containing gluten")).toHaveFocus());
      await user.keyboard("{Enter}");
      expect(chip("Cereals containing gluten")).toHaveAttribute("aria-pressed", "false");
      at(700);
      await user.keyboard("{Enter}");
      expect(chip("Cereals containing gluten")).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("keeps a mouse, a finger and a keyboard off the screen behind, while it reads and after", async () => {
    const { user, press } = setup(where);
    const behind =
      where === "the floor plan"
        ? await screen.findByLabelText(/^Table 2 Luis/)
        : within((await screen.findByText("Luis")).closest("li")!).getByRole("button", { name: "Seat" });
    const read = await press("Ana");

    for (const state of ["reading", "read"]) {
      if (state === "read") {
        await read.answer();
        await ready();
      }
      await expect(user.click(behind)).rejects.toThrow(/pointer-events: none/);
      await expect(user.pointer({ keys: "[TouchA]", target: behind })).rejects.toThrow(/pointer-events: none/);
      act(() => behind.focus());
      expect(theWindow()).toContainElement(document.activeElement as HTMLElement);
      for (let i = 0; i < 4; i++) {
        await user.tab();
        expect(theWindow()).toContainElement(document.activeElement as HTMLElement);
      }
    }
    expect(theWindow()).toHaveAccessibleDescription(/for Ana\./);
  });

  describe("when the read fails", () => {
    const UNREACHED = "The server could not be reached, so this has not been read.";
    it.each<[string, (read: HeldRead) => Promise<void>, string]>([
      ["there is no network", (read) => read.cut(), UNREACHED],
      ["the server fails", (read) => read.fail(500, "internal"), "The server answered with an error, so this has not been read."],
    ])("says so, shows nothing old and reads again when asked: %s", async (_, fail, said) => {
      const { ana, user, reads, press } = setup(where, { dietary: recorded("eggs"), commentary: "Old note" });
      await fail(await press("Ana"));

      const alert = await inWindow().findByRole("alert");
      expect(alert).toHaveTextContent(FAILED);
      expect(alert).toHaveTextContent(said);
      expect(theWindow()).toHaveAccessibleDescription(/for Ana\./);
      expect(inWindow().queryByRole("button", { name: "Eggs" })).not.toBeInTheDocument();
      expect(inWindow().queryByDisplayValue("Old note")).not.toBeInTheDocument();
      expect(inWindow().queryByText(LOADING)).not.toBeInTheDocument();
      expect(save()).toBeDisabled();

      ana.change({ dietary: recorded("milk") });
      await user.click(chip("Try again"));
      await waitFor(() => expect(reads).toHaveLength(2));
      expect(inWindow().getByRole("status")).toHaveTextContent(LOADING);
      expect(inWindow().queryByRole("alert")).not.toBeInTheDocument();
      expect(theWindow()).toHaveFocus();
      await reads[1].answer();
      await ready();
      expect(chip("Milk (including lactose)")).toHaveAttribute("aria-pressed", "true");
      expect(chip("Eggs")).toHaveAttribute("aria-pressed", "false");
      expect(save()).toBeEnabled();
    });

    it("gives up after 15 seconds, and can then be closed", async () => {
      const { user, press } = setup(where);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      await press("Ana");
      await act(async () => vi.advanceTimersByTime(14_000));
      expect(inWindow().getByRole("status")).toHaveTextContent(LOADING);
      await act(async () => vi.advanceTimersByTime(1_500));
      expect(await inWindow().findByRole("alert")).toHaveTextContent(UNREACHED);
      vi.useRealTimers();
      await closeWith(user, "Cancel");
    });

    it("says that the booking no longer exists, and does not offer to read it again", async () => {
      const { press } = setup(where);
      await (await press("Ana")).fail(404, "reservation_not_found");
      expect(await inWindow().findByRole("alert")).toHaveTextContent(/^This reservation no longer exists\.$/);
      expect(inWindow().queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
      expect(save()).toBeDisabled();
    });
  });

  it("keeps its guest and what was entered when the screen behind changes", async () => {
    const { ana, user, press, room, net, queryClient } = setup(where);
    const read = await press("Ana");
    const changeBehind = async (date: string) => {
      room.tables = [];
      room.waiting = [];
      await act(async () => {
        window.history.replaceState(null, "", `/?date=${date}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
        await queryClient.invalidateQueries();
      });
      await settled();
      expect(theWindow()).toHaveAccessibleDescription(/for Ana\./);
      expect(inWindow().getByText("2 guests · Table 1 · 21:00")).toBeInTheDocument();
    };
    await changeBehind("2026-11-21");
    await read.answer();
    await ready();
    await record(user, "Peanuts");
    await user.type(field("Note"), "By the window");
    // The window reads its booking again as well.
    net.slow = false;
    await changeBehind("2026-11-22");

    expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
    expect(field("Note")).toHaveValue("By the window");
    await user.click(save());
    await waitFor(() => expect(ana.stored).toMatchObject({ commentary: "By the window", dietary: { allergens: ["peanuts"] } }));
  });

  it("turns its fields off when somebody else cancels the booking, and deletes what was recorded when asked", async () => {
    const { ana, user, press, net, queryClient } = setup(where, { dietary: recorded("eggs") });
    await (await press("Ana")).answer();
    await ready();
    await user.type(field("Note"), "By the window");
    net.slow = false;
    ana.change({ status: "cancelled", tables: [] });
    await act(() => queryClient.invalidateQueries());

    expect(await inWindow().findByRole("alert")).toHaveTextContent(/^Not saved: .* Its status is now: Cancelled\. This can no longer be saved\.$/);
    expect(field("Note")).toBeDisabled();
    expect(inWindow().getByText("2 guests · Table 1 · 21:00")).toBeInTheDocument();
    await user.click(chip("Delete allergies and diets"));
    const asked = within(await screen.findByRole("dialog", { name: "Delete allergies and diets?" }));
    await user.click(asked.getByRole("button", { name: "Delete allergies and diets" }));
    await waitFor(() => expect(inWindow().getByRole("alert").textContent).toBe("The allergies and diets were deleted. Your other changes were not saved. The status of this booking is now: Cancelled."));
    expect(ana.stored).toMatchObject({ dietary: undefined, commentary: "" });
    await settled();
    expect(theWindow()).toBeInTheDocument();
    expect(field("Note")).toHaveValue("By the window");
  });

  it("stays open when the venue's night changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 20, 23, 50) });
    const { user, press } = setup(where);
    await (await press("Ana")).answer();
    await ready();
    await record(user, "Peanuts");
    vi.setSystemTime(new Date(2026, 10, 21, 0, 10));
    await act(async () => void fireEvent(document, new Event("visibilitychange")));
    await settled();
    expect(theWindow()).toHaveAccessibleDescription(/for Ana\./);
    expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
  });
});
