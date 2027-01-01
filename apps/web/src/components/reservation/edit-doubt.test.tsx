import { focusManager } from "@tanstack/react-query";
import { act, configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
// It decides which messages take the place of another one, in the app and here.
import "@/components/ui/sonner";
import { SLOW_MS } from "@/hooks/use-keyed-write";
import type { Reservation } from "@/lib/api";
import type { Dietary } from "@/lib/dietary";
import { fakeBooking } from "@/test/fake-booking";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { EditReservationDialog } from "./edit-reservation-dialog";

const UPDATED = /^Reservation updated/;
const DELETED = /^Allergies and diets deleted/;

const recorded = (...allergens: Dietary["allergens"]): Dietary => ({ allergens, diets: [], note: "", consented: true, recordedAt: "", recordedBy: null, consentVersion: null });
const booking = (id: string, name: string, over: Partial<Reservation> = {}): Reservation => ({
  id,
  venueId: "v1",
  date: "2026-11-20",
  time: "21:00",
  service: "dinner",
  partySize: 2,
  status: "booked",
  version: 1,
  bookedVia: "staff",
  guest: { name, contact: "600111222", consent: "unknown" },
  rating: null,
  commentary: "",
  ...over,
});

// As main.tsx renders the app: whatever runs twice there must say things once.
beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));
afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  resetApiMocks();
});

/** What happens to a save: it is not answered and was `lost` or `written`, it waits for `letGo`, or it is refused as busy. */
type Net = "answers" | "lost" | "written" | "waits" | "busy";

/** The screen of the agenda, for this: the bookings of Ana and Berta, each with a button that opens it as it is stored. */
function setup(ana: Partial<Reservation> = {}, berta: Partial<Reservation> = {}) {
  const servers = { Ana: fakeBooking(booking("r1", "Ana", ana)), Berta: fakeBooking(booking("r2", "Berta", berta)) };
  mockApi({ "GET /v1/venues/v1/config": { body: { dietaryEnabled: true } }, ...servers.Ana.routes, ...servers.Berta.routes });
  const engine = globalThis.fetch;
  const used = new Set<string>();
  const net = { saves: "answers" as Net };
  const waiting: (() => void)[] = [];
  // A key that was used answers the booking as it is now and writes nothing, as the engine does (C2).
  const send = async (input: RequestInfo | URL, init: RequestInit) => {
    const key = (init.headers as Record<string, string>)["Idempotency-Key"];
    const server = String(input).includes("/r1/") ? servers.Ana : servers.Berta;
    if (used.has(key)) return new Response(JSON.stringify(server.stored));
    const answer = await engine(input, init);
    if (answer.ok) used.add(key);
    return answer;
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST") return engine(input, init);
    const how = net.saves;
    if (how === "busy") return new Response(JSON.stringify({ code: "venue_busy" }), { status: 503 });
    if (how === "waits") await new Promise<void>((resolve) => waiting.push(resolve));
    if (how === "lost") throw new TypeError("Failed to fetch");
    const answer = await send(input, init);
    if (how === "written") throw new TypeError("Failed to fetch");
    return answer;
  });

  function Agenda() {
    const [editing, setEditing] = useState<Reservation | null>(null);
    return (
      <>
        {(["Ana", "Berta"] as const).map((name) => (
          <button key={name} onClick={() => setEditing({ ...servers[name].stored })}>{`Edit ${name}`}</button>
        ))}
        <EditReservationDialog venueId="v1" reservation={editing} onOpenChange={(open) => !open && setEditing(null)} />
      </>
    );
  }
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <Agenda />
    </NavigationProvider>,
  );
  const user = userEvent.setup({ pointerEventsCheck: 0 });

  const open = async (name: "Ana" | "Berta" = "Ana") => {
    await user.click(screen.getByText(`Edit ${name}`));
    await screen.findByRole("dialog");
  };
  const close = async () => {
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  };
  /** Presses Save, on a network that does `how` to it and answers the ones after it. */
  const save = async (how: Net = "answers") => {
    net.saves = how;
    await user.click(screen.getByRole("button", { name: "Save" }));
    await settled();
    net.saves = "answers";
  };
  return {
    ana: servers.Ana,
    net,
    user,
    open,
    close,
    save,
    addEggs: async () => {
      await user.click(screen.getByRole("button", { name: "Add allergies or diets" }));
      await user.click(screen.getByRole("button", { name: "Eggs" }));
      await user.click(screen.getByRole("checkbox"));
    },
    takeOffPeanuts: () => user.click(screen.getByRole("button", { name: "Peanuts" })),
    note: (text: string) => user.type(screen.getByLabelText("Note"), text),
    /** Somebody else changes a booking, and this screen hears of it. */
    elsewhere: async (changes: Partial<Reservation>, name: "Ana" | "Berta" = "Ana") => {
      servers[name].change(changes);
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await settled();
    },
    letGo: async () => {
      await act(async () => waiting.splice(0).forEach((go) => go()));
      await settled();
    },
  };
}
type Screen = ReturnType<typeof setup>;

/** The answers and reads that were on their way have come. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
/** The messages that nobody has taken away. One that is leaving the screen no longer counts. */
const messages = () => toast.getToasts().map((one) => ("title" in one ? String(one.title) : ""));
const doubts = () => messages().filter((one) => one.startsWith("We do not know if it was saved: Ana · 21:00."));

/** What the cross of a message does. The messages of the tests are drawn without it. */
const takeAway = () =>
  act(() => {
    const [one] = toast.getToasts();
    toast.dismiss(one.id);
    if ("onDismiss" in one) one.onDismiss?.(one);
  });

/** The doubt is still there for the person to look into, and nothing says how that save ended. */
function stillInDoubt() {
  expect(doubts()).toHaveLength(1);
  expect(messages().filter((one) => UPDATED.test(one) || DELETED.test(one))).toEqual([]);
  expect(screen.queryByText(DELETED)).not.toBeInTheDocument();
}

const CLOSED = ["cancelled", "no_show"] as const;
const WAYS = ["lost", "written"] as const;
const each = CLOSED.flatMap((status) => WAYS.map((how) => [status, how] as const));

describe("a save without an answer, in the window that sent it", () => {
  it.each(each)("stays in doubt when the booking is %s and the save was %s", async (status, how) => {
    const { ana, open, addEggs, save, elsewhere } = setup();
    await open();
    await addEggs();
    await save(how);
    await elsewhere({ status });
    stillInDoubt();
    expect(ana.stored.dietary?.allergens).toEqual(how === "written" ? ["eggs"] : undefined);
  });

  it.each(WAYS)("stays in doubt when a no-show is undone and the save was %s", async (how) => {
    const { open, addEggs, save, elsewhere } = setup();
    await open();
    await addEggs();
    await save(how);
    await elsewhere({ status: "no_show" });
    await elsewhere({ status: "booked" });
    stillInDoubt();
  });

  it.each(WAYS)("stays in doubt when the form is put back as it was, the booking is closed and the save was %s", async (how) => {
    const { user, open, addEggs, save, elsewhere } = setup();
    await open();
    await addEggs();
    await save(how);
    await user.click(screen.getByRole("button", { name: "Eggs" }));
    await elsewhere({ status: "cancelled" });
    stillInDoubt();
  });

  it.each(each)("stays in doubt for a deletion when the booking is %s and it was %s", async (status, how) => {
    const { ana, open, takeOffPeanuts, save, elsewhere } = setup({ dietary: recorded("peanuts") });
    await open();
    await takeOffPeanuts();
    await save(how);
    await elsewhere({ status });
    stillInDoubt();
    expect(ana.stored.dietary?.allergens).toEqual(how === "written" ? undefined : ["peanuts"]);
  });

  it("stays in doubt for a deletion that was written when milk is recorded afterwards", async () => {
    const { ana, open, takeOffPeanuts, save, elsewhere } = setup({ dietary: recorded("peanuts") });
    await open();
    await takeOffPeanuts();
    await save("written");
    await elsewhere({ status: "no_show" });
    await elsewhere({ status: "booked", dietary: recorded("milk") });
    stillInDoubt();
    expect(ana.stored.dietary?.allergens).toEqual(["milk"]);
  });
});

describe("a save without an answer, once its window is closed and the booking opened again", () => {
  const ENTERED: [string, Partial<Reservation>, (screen: Screen) => Promise<void>][] = [
    ["an allergy", {}, ({ addEggs }) => addEggs()],
    ["a note", {}, ({ note }) => note("Terrace")],
    ["a deletion", { dietary: recorded("peanuts") }, ({ takeOffPeanuts }) => takeOffPeanuts()],
    [
      "a deletion and a note",
      { dietary: recorded("peanuts") },
      async ({ takeOffPeanuts, note }) => {
        await takeOffPeanuts();
        await note("Terrace");
      },
    ],
  ];
  const all = ENTERED.flatMap(([what, ana, enter]) => WAYS.map((how) => [what, how, ana, enter] as const));

  async function openedAgain(how: Net, ana: Partial<Reservation>, enter: (screen: Screen) => Promise<void>) {
    const it = setup(ana);
    await it.open();
    await enter(it);
    await it.save(how);
    await it.close();
    await it.open();
    stillInDoubt();
    return it;
  }

  it.each(all)("stays in doubt for %s that was %s, when the booking is cancelled", async (_, how, ana, enter) => {
    const { elsewhere } = await openedAgain(how, ana, enter);
    await elsewhere({ status: "cancelled" });
    stillInDoubt();
  });

  it.each(all)("stays in doubt for %s that was %s, when a no-show is marked and undone", async (_, how, ana, enter) => {
    const { elsewhere } = await openedAgain(how, ana, enter);
    await elsewhere({ status: "no_show" });
    stillInDoubt();
    await elsewhere({ status: "booked" });
    stillInDoubt();
  });

  it("stays in doubt when it is opened on a no-show that is then undone", async () => {
    const { open, addEggs, save, close, elsewhere } = setup();
    await open();
    await addEggs();
    await save("lost");
    await close();
    await elsewhere({ status: "no_show" });
    await open();
    await elsewhere({ status: "booked" });
    stillInDoubt();
  });

  it.each(WAYS)("stays in doubt when something else of the booking is saved, and it was %s", async (how) => {
    const { ana, note, save } = await openedAgain(how, {}, ({ addEggs }) => addEggs());
    await note("Terrace");
    await save();
    expect(ana.stored.commentary).toBe("Terrace");
    expect(messages().filter((one) => UPDATED.test(one))).toHaveLength(1);
    expect(doubts()).toHaveLength(1);
    expect(ana.stored.dietary?.allergens).toEqual(how === "written" ? ["eggs"] : undefined);
  });

  it.each(WAYS)("stays in doubt when something else of the booking is refused, and it was %s", async (how) => {
    const { ana, note, save } = await openedAgain(how, {}, ({ addEggs }) => addEggs());
    await note("Terrace");
    ana.change({ rating: 3 });
    await save();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Not saved: this booking changed/);
    stillInDoubt();
  });

  it("stays in doubt while it is sent again and the booking is cancelled, and then says that it was not saved", async () => {
    const { ana, open, addEggs, save, close, elsewhere, letGo } = setup();
    await open();
    await addEggs();
    await save("lost");
    await save("waits");
    await close();
    await open();
    await elsewhere({ status: "cancelled" });
    stillInDoubt();

    await letGo();
    expect(doubts()).toEqual([]);
    expect(messages().filter((one) => one.startsWith("Not saved: this booking changed while you had it open."))).toHaveLength(1);
    expect(ana.stored.dietary).toBeUndefined();
  });

  it("stays in doubt while it takes long, when something else of the booking is saved", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const { ana, open, addEggs, save, close, note } = setup();
    await open();
    await addEggs();
    await save("waits");
    await act(async () => vi.advanceTimersByTime(SLOW_MS + 500));
    expect(doubts()).toHaveLength(1);
    await close();
    await open();
    await note("Terrace");
    await save();
    expect(ana.stored.commentary).toBe("Terrace");
    expect(doubts()).toHaveLength(1);
  });
});

describe("a doubt goes away", () => {
  it.each(WAYS)("when the same save is answered as saved, and it was %s", async (how) => {
    const { ana, open, addEggs, save } = setup();
    await open();
    await addEggs();
    await save(how);
    stillInDoubt();
    await save();
    expect(doubts()).toEqual([]);
    expect(messages().filter((one) => UPDATED.test(one))).toHaveLength(1);
    expect(ana.stored.dietary?.allergens).toEqual(["eggs"]);
  });

  it("when the same save is refused, which the window says", async () => {
    const { ana, open, addEggs, save } = setup();
    await open();
    await addEggs();
    await save("lost");
    ana.change({ rating: 3 });
    await save();
    expect(doubts()).toEqual([]);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /^Your change to allergies and diets was not saved: this booking changed while you had it open\. Close this, open it again and repeat it\.$/,
    );
  });

  it("when the person takes it away, and does not come back", async () => {
    const { open, addEggs, save, close, note, elsewhere } = setup();
    await open();
    await addEggs();
    await save("lost");
    await close();
    takeAway();
    expect(doubts()).toEqual([]);

    await open();
    await note("Terrace");
    await save();
    await open();
    await elsewhere({ status: "cancelled" });
    expect(doubts()).toEqual([]);
  });
});

describe("a second doubt of the same booking", () => {
  it("keeps the message until both are settled", async () => {
    const { ana, open, addEggs, note, save, close } = setup();
    await open();
    await addEggs();
    await save("lost");
    await close();
    await open();
    await note("Terrace");
    await save("lost");
    await save();
    expect(ana.stored.commentary).toBe("Terrace");
    expect(ana.stored.dietary).toBeUndefined();
    expect(doubts()).toHaveLength(1);
  });

  it("is not the one of another booking", async () => {
    const { open, addEggs, note, save, close } = setup();
    await open("Berta");
    await note("Terrace");
    await save("lost");
    await close();
    await open();
    await addEggs();
    await save("lost");
    expect(messages()).toHaveLength(2);
    await save();
    expect(doubts()).toEqual([]);
    expect(messages().filter((one) => one.startsWith("We do not know if it was saved: Berta"))).toHaveLength(1);
  });

  it("goes with its own answer when the person had taken the first one away", async () => {
    const { open, addEggs, note, save, close } = setup();
    await open();
    await addEggs();
    await save("lost");
    await close();
    takeAway();
    await open();
    await note("Terrace");
    await save("lost");
    expect(doubts()).toHaveLength(1);
    await save();
    expect(doubts()).toEqual([]);
  });
});

describe("a doubt is left alone", () => {
  it("by an answer that says nothing of the save", async () => {
    const { open, addEggs, save } = setup();
    await open();
    await addEggs();
    await save("lost");
    await save("busy");
    stillInDoubt();
  });

  it("by what happens to another booking", async () => {
    const { open, addEggs, save, close, note, elsewhere } = setup();
    await open();
    await addEggs();
    await save("lost");
    await close();
    await open("Berta");
    await note("Terrace");
    await save();
    await open("Berta");
    await elsewhere({ status: "cancelled" }, "Berta");
    expect(doubts()).toHaveLength(1);
  });
});

describe("what was left unsaved when the allergies were deleted", () => {
  const UNSAVED = "The allergies and diets were deleted. Your other changes were not saved. The status of this booking is now: Cancelled.";
  const DELETE = { name: "Delete allergies and diets" };
  async function deleted({ user, open, note, elsewhere }: Screen, name: "Ana" | "Berta") {
    await open(name);
    await note("Terrace");
    await elsewhere({ status: "cancelled" }, name);
    await user.click(screen.getByRole("button", DELETE));
    const question = within(await screen.findByRole("dialog", { name: "Delete allergies and diets?" }));
    await user.click(question.getByRole("button", DELETE));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete allergies and diets?" })).not.toBeInTheDocument());
  }

  it("is said of each booking in its own window", async () => {
    const page = setup({ dietary: recorded("peanuts") }, { dietary: recorded("milk") });
    for (const name of ["Ana", "Berta"] as const) {
      await deleted(page, name);
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(UNSAVED));
      expect(screen.getByRole("dialog")).toHaveAccessibleDescription(expect.stringContaining(name));
      expect(screen.getByLabelText("Note")).toHaveValue("Terrace");
      await page.close();
    }
    expect(messages()).toEqual([]);
  });

  it("is said of each booking in a message of its own when the windows were closed before the answers", async () => {
    const page = setup({ dietary: recorded("peanuts") }, { dietary: recorded("milk") });
    page.net.saves = "waits";
    for (const name of ["Ana", "Berta"] as const) {
      await deleted(page, name);
      await page.close();
    }
    expect(messages()).toEqual([]);
    await page.letGo();
    const said = toast.getToasts().map((one) => ("title" in one ? [one.type, one.title, one.description] : []));
    expect(said).toEqual(expect.arrayContaining([["error", UNSAVED, "Ana · 21:00"], ["error", UNSAVED, "Berta · 21:00"]]));
  });
});
