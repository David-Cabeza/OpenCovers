import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import { SLOW_MS } from "@/hooks/use-keyed-write";
import type { Reservation } from "@/lib/api";
import type { Dietary } from "@/lib/dietary";
import { fakeBooking } from "@/test/fake-booking";
import { type MockResponse, type RecordedRequest, mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { EditReservationDialog } from "./edit-reservation-dialog";

const MODIFY_PATH = "/v1/venues/v1/reservations/r1/modify";
const DONE = "Reservation updated";
const INVALID = "Some of the details are not valid. Check them and try again.";
const DOUBT = /^We do not know if it was saved: Jane Doe · 20:30/;

const BOOKING: Reservation = {
  id: "r1",
  venueId: "v1",
  date: "2026-11-20",
  time: "20:30",
  service: "dinner",
  partySize: 2,
  status: "booked",
  version: 1,
  bookedVia: "staff",
  guest: { name: "Jane Doe", contact: "jane@example.com", consent: "unknown" },
  rating: 4,
  commentary: "Window seat",
};

afterEach(() => {
  vi.useRealTimers();
  resetApiMocks();
});

/**
 * The dialog with its allergy fields out, on a network whose answers to a save wait for `answer`. `first` answers the
 * first save, which writes nothing then.
 */
async function setup(first?: MockResponse, booking = BOOKING) {
  const server = fakeBooking(booking);
  const api = mockApi({
    "GET /v1/venues/v1/config": { body: { dietaryEnabled: true } },
    ...server.routes,
    [`POST ${MODIFY_PATH}`]: (req: RecordedRequest) => {
      const answer = first ?? server.routes[`POST ${MODIFY_PATH}`](req);
      first = undefined;
      return answer;
    },
  });
  const reach = globalThis.fetch;
  const waiting: ((lost?: "lost") => void)[] = [];
  let slow = true;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await reach(input, init);
    if (!slow || init?.method !== "POST") return res;
    const lost = await new Promise<"lost" | undefined>((resolve) => waiting.push(resolve));
    if (lost) throw new TypeError("Failed to fetch");
    return res;
  });
  const onOpenChange = vi.fn();
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <EditReservationDialog venueId="v1" reservation={booking} onOpenChange={onOpenChange} />
    </NavigationProvider>,
  );
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  if (!booking.dietary) await user.click(await screen.findByRole("button", { name: "Add allergies or diets" }));
  await screen.findByRole("button", { name: "Peanuts" });
  const sends = () => api.calls("POST", MODIFY_PATH);
  /** Corrects the field called `label` and presses Save. The answer does not come yet. */
  const saveSlowly = async (label = "Contact") => {
    await user.type(screen.getByLabelText(label), "1");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Saving…" });
  };
  const answer = async (lost?: "lost") => {
    await waitFor(() => expect(waiting).toHaveLength(sends().length));
    await act(async () => waiting.splice(0).forEach((resolve) => resolve(lost)));
  };
  /** From here on the server answers at once. */
  const instant = () => void (slow = false);
  return { server, sends, onOpenChange, user, saveSlowly, answer, instant };
}

const chip = (name: string) => screen.getByRole("button", { name });
const saving = () => screen.getByRole("button", { name: "Saving…" });
type User = ReturnType<typeof userEvent.setup>;

const write = (label: string) => async (user: User) => user.type(screen.getByLabelText(label), " more");
const choose = (label: string, option: string) => async (user: User) => {
  await user.click(screen.getByRole("combobox", { name: label }));
  const found = screen.queryByRole("option", { name: option });
  if (found) await user.click(found);
};
const value = (label: string) => () => (screen.getByLabelText(label) as HTMLInputElement).value;
const text = (label: string) => () => screen.getByRole("combobox", { name: label }).textContent;
const pressed = (name: string) => () => chip(name).getAttribute("aria-pressed");

describe("while an edit is being saved", () => {
  it.each([
    ["an allergy", (user: User) => user.click(chip("Peanuts")), pressed("Peanuts"), "Contact"],
    ["a diet", (user: User) => user.click(chip("Vegan")), pressed("Vegan"), "Contact"],
    ["the allergy detail", write("Other allergy or diet detail"), value("Other allergy or diet detail"), "Contact"],
    ["the name", write("Guest name"), value("Guest name"), "Contact"],
    ["the contact", write("Contact"), value("Contact"), "Note"],
    ["the note", write("Note"), value("Note"), "Contact"],
    ["the contact permission", choose("Contact permission", "Granted"), text("Contact permission"), "Contact"],
    ["the rating", choose("Rating", "5"), text("Rating"), "Contact"],
  ])("takes no change of %s", async (_, change, shown, first) => {
    const { sends, onOpenChange, user, saveSlowly, answer } = await setup();
    await saveSlowly(first);
    const sent = shown();

    await change(user);
    expect(shown()).toBe(sent);

    await answer();
    expect(await screen.findByText(DONE)).toBeInTheDocument();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(sends()).toHaveLength(1);
  });

  it("shows every field as disabled, however long the answer takes, and can still be closed", async () => {
    const { onOpenChange, user, saveSlowly } = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    await saveSlowly();
    await act(async () => vi.advanceTimersByTime(SLOW_MS + 500));
    expect(await screen.findByText(DOUBT)).toBeInTheDocument();

    const dialog = within(screen.getByRole("dialog"));
    const controls = [...dialog.getAllByRole("button"), ...dialog.getAllByRole("textbox"), ...dialog.getAllByRole("combobox")];
    const live = controls.filter((control) => !control.matches(":disabled"));
    expect(live.map((control) => control.textContent)).toEqual(["Cancel", "Saving…", "Close"]);
    expect(saving()).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("moves the focus from a field to Save, which says it is saving and sends nothing more", async () => {
    const { sends, user, answer } = await setup();
    await user.type(screen.getByLabelText("Contact"), "1{Enter}");
    await screen.findByRole("button", { name: "Saving…" });

    expect(saving()).toHaveFocus();
    expect(saving()).not.toBeDisabled();
    await user.keyboard("999{Enter} ");
    expect(screen.getByLabelText("Contact")).toHaveValue("jane@example.com1");

    await answer("lost");
    expect(await screen.findByRole("button", { name: "Save" })).toBeEnabled();
    expect(sends()).toHaveLength(1);
  });

  it("keeps Tab going round what is still on, in both directions", async () => {
    const { user, saveSlowly } = await setup();
    await saveSlowly();
    const visit = async (shift: boolean) => {
      const seen: (string | null)[] = [];
      for (let i = 0; i < 4; i++) {
        await user.tab({ shift });
        seen.push(document.activeElement!.textContent);
      }
      return seen;
    };

    expect(await visit(false)).toEqual(["Close", "Cancel", "Saving…", "Close"]);
    expect(await visit(true)).toEqual(["Saving…", "Cancel", "Close", "Saving…"]);
  });

  it("sends one save, however often it is pressed", async () => {
    const { sends, user, answer } = await setup();
    await user.type(screen.getByLabelText("Contact"), "1");
    const form = screen.getByRole("button", { name: "Save" }).closest("form")!;

    fireEvent.submit(form);
    // Promises only, so the screen is not drawn again yet.
    for (let i = 0; i < 50 && sends().length === 0; i++) await Promise.resolve();
    expect(sends()).toHaveLength(1);
    fireEvent.submit(form);
    await answer();

    expect(await screen.findByText(DONE)).toBeInTheDocument();
    expect(sends()).toHaveLength(1);
  });
});

describe("an edit that is not known to be saved", () => {
  it.each([
    ["its answer is lost", undefined, "lost" as const, DOUBT],
    ["it is refused", { status: 400, body: { code: "invalid_request" } }, undefined, INVALID],
  ])("keeps what was typed and takes changes again when %s", async (_, modify, lost, said) => {
    const { sends, onOpenChange, user, saveSlowly, answer } = await setup(modify);
    await user.click(chip("Peanuts"));
    await user.click(screen.getByRole("checkbox"));
    await saveSlowly();
    await answer(lost);

    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(screen.queryByText(DONE)).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Contact")).toHaveValue("jane@example.com1");

    await user.click(chip("Eggs"));
    await user.type(screen.getByLabelText("Note"), " please");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1].body).toMatchObject({
      guest: { contact: "jane@example.com1" },
      commentary: "Window seat please",
      dietary: { allergens: expect.arrayContaining(["eggs", "peanuts"]) },
    });
  });
});

const recorded = (...allergens: Dietary["allergens"]): Dietary => ({ allergens, diets: [], note: "", consented: true, recordedAt: "", recordedBy: null, consentVersion: null });
const MILK = recorded("milk");
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const GAPS = [0, 250, 600, 1500];

describe("Save with a keyboard, when somebody else has changed the booking", () => {
  /** Peanuts are chosen here while somebody else records milk, and the focus is on Save. */
  async function crossed(change: Partial<Reservation> = { dietary: MILK }) {
    const dialog = await setup();
    await dialog.user.click(chip("Peanuts"));
    await dialog.user.click(screen.getByRole("checkbox"));
    dialog.server.change(change);
    dialog.instant();
    act(() => screen.getByRole("button", { name: "Save" }).focus());
    return dialog;
  }

  it.each([
    ...GAPS.map((gap) => ["Enter", gap, "{Enter}"] as const),
    ...GAPS.map((gap) => ["the space bar", gap, " "] as const),
  ])("keeps the allergy they recorded (%s, %i ms)", async (_, gap, key) => {
    const { server, user, sends, onOpenChange } = await crossed();

    await user.keyboard(key);
    if (gap) await wait(gap);
    await user.keyboard(key);
    await wait(100);

    expect(server.stored.dietary?.allergens).toEqual(["milk"]);
    expect(sends()).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/^Your change to allergies and diets was not saved: this booking changed/);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
  });

  it.each([
    ["Enter", "Enter"],
    ["the space bar", " "],
  ])("keeps it with %s held down", async (_, key) => {
    const { server, user } = await crossed();

    for (let i = 0; i < 20; i++) {
      await user.keyboard(`{${key}>}`);
      await wait(10);
    }
    await user.keyboard(`{/${key}}`);
    await wait(100);

    expect(server.stored.dietary?.allergens).toEqual(["milk"]);
  });

  it("does not close the window over the message that the booking was cancelled", async () => {
    const { user, onOpenChange } = await crossed({ status: "cancelled" });

    await user.keyboard("{Enter}");
    await wait(250);
    await user.keyboard("{Enter}");

    expect(screen.getByRole("alert")).toHaveTextContent("Its status is now: Cancelled.");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("puts the focus on the message, with the fields before it and the buttons after it", async () => {
    const { user } = await crossed();
    await user.keyboard("{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByLabelText("Note")).toHaveFocus();
    act(() => alert.focus());
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Save" })).toHaveFocus();
  });

  it("leaves the focus in the field where the person is correcting it", async () => {
    const { user } = await crossed();
    await user.keyboard("{Enter}");
    await screen.findByRole("alert");

    await user.type(screen.getByLabelText("Note"), " please");

    expect(screen.getByLabelText("Note")).toHaveFocus();
    expect(screen.getByLabelText("Note")).toHaveValue("Window seat please");
  });

  it("puts the focus on the message when the booking is gone", async () => {
    const { user, answer, saveSlowly } = await setup({ status: 404, body: { code: "reservation_not_found" } });
    await saveSlowly();
    await answer();

    expect(await screen.findByRole("alert")).toHaveFocus();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("Save with a keyboard, after a deletion that failed", () => {
  const FAILURES: [string, "lost" | undefined, MockResponse | undefined, string | RegExp][] = [
    ["the network is cut", "lost", undefined, DOUBT],
    ["a proxy answers 502", undefined, { status: 502 }, DOUBT],
    ["the venue is busy, 503", undefined, { status: 503, body: { code: "venue_busy" } }, /^Another change/],
    ["the server refuses it, 400", undefined, { status: 400, body: { code: "invalid_request" } }, INVALID],
  ];

  /** Peanuts are taken off here, the deletion fails, and somebody else has recorded milk, which has to stay. */
  async function failed(lost: "lost" | undefined, modify: MockResponse | undefined) {
    const dialog = await setup(modify ?? { status: 502 }, { ...BOOKING, dietary: recorded("peanuts") });
    await dialog.user.click(chip("Peanuts"));
    dialog.server.change({ dietary: recorded("peanuts", "milk") });
    act(() => screen.getByRole("button", { name: "Save" }).focus());
    return { ...dialog, fail: () => dialog.answer(lost) };
  }

  it.each(FAILURES.flatMap(([why, lost, modify, said]) => GAPS.map((gap) => [why, gap, lost, modify, said] as const)))(
    "deletes nothing when %s (%i ms)",
    async (_, gap, lost, modify, said) => {
      const { server, user, sends, fail, instant } = await failed(lost, modify);
      await user.keyboard("{Enter}");
      await fail();
      instant();
      if (gap) await wait(gap);
      await user.keyboard("{Enter}");
      await user.keyboard(" ");
      await wait(50);

      expect(server.stored.dietary?.allergens).toEqual(["peanuts", "milk"]);
      expect(sends()).toHaveLength(1);
      expect(await screen.findByText(said)).toBeInTheDocument();
      expect(screen.getByRole("dialog")).toHaveFocus();
      await user.tab();
      expect(chip("Cereals containing gluten")).toHaveFocus();
    },
  );

  it.each(FAILURES)("deletes nothing when %s, with Enter held down", async (_, lost, modify) => {
    const { server, user, fail, instant } = await failed(lost, modify);
    await user.keyboard("{Enter>}");
    await fail();
    instant();
    for (let i = 0; i < 20; i++) {
      await user.keyboard("{Enter>}");
      await wait(10);
    }
    await user.keyboard("{/Enter}");
    await wait(50);

    expect(server.stored.dietary?.allergens).toEqual(["peanuts", "milk"]);
  });
});

describe("a press on Save that began while it was saving", () => {
  const REFUSED = { status: 400, body: { code: "invalid_request" } };

  /** Peanuts are taken off here and Save is pressed. Somebody else has recorded milk, which has to stay. */
  async function deleting(first: MockResponse) {
    const dialog = await setup(first, { ...BOOKING, dietary: recorded("peanuts") });
    await dialog.user.click(chip("Peanuts"));
    dialog.server.change({ dietary: recorded("peanuts", "milk") });
    await dialog.user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saving()).toHaveAttribute("aria-disabled", "true"));
    const fail = async (lost?: "lost") => {
      await dialog.answer(lost);
      dialog.instant();
      await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).not.toHaveAttribute("aria-disabled"));
    };
    return { ...dialog, fail };
  }

  const WAYS: [string, (user: User, target: () => HTMLElement, fail: () => Promise<void>) => Promise<unknown>][] = [
    ["a mouse", async (user, target, fail) => {
      await user.pointer({ keys: "[MouseLeft>]", target: target() });
      await fail();
      await user.pointer({ keys: "[/MouseLeft]", target: target() });
    }],
    ["a finger", async (user, target, fail) => {
      await user.pointer({ keys: "[TouchA>]", target: target() });
      await fail();
      await user.pointer({ keys: "[/TouchA]", target: target() });
    }],
    ["the space bar", async (user, _, fail) => {
      await user.keyboard("[Space>]");
      await fail();
      await user.keyboard("[/Space]");
    }],
    // It sends a click and nothing else, when its own double tap is over.
    ["a screen reader", async (_, target, fail) => {
      await fail();
      act(() => target().click());
    }],
  ];
  const save = () => screen.getByRole("button", { name: /^(Save|Saving…)$/ });

  describe.each(WAYS)("with %s", (_, straddle) => {
    it.each<[string, "lost" | undefined, MockResponse]>([
      ["the network is cut", "lost", { status: 502 }],
      ["a proxy answers 502", undefined, { status: 502 }],
      ["the server refuses it", undefined, REFUSED],
    ])("deletes nothing when %s", async (_, lost, first) => {
      const { server, user, sends, onOpenChange, fail } = await deleting(first);
      await straddle(user, save, () => fail(lost));
      await wait(100);

      expect(server.stored.dietary?.allergens).toEqual(["peanuts", "milk"]);
      expect(sends()).toHaveLength(1);
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it("keeps the allergy that somebody else recorded", async () => {
      const { server, user, sends, answer, instant } = await setup();
      await user.click(chip("Peanuts"));
      await user.click(screen.getByRole("checkbox"));
      server.change({ dietary: MILK });
      await user.click(save());
      await straddle(user, save, async () => {
        await answer();
        instant();
        await screen.findByRole("alert");
      });
      await wait(100);

      expect(server.stored.dietary?.allergens).toEqual(["milk"]);
      expect(sends()).toHaveLength(1);
      expect(chip("Peanuts")).toHaveAttribute("aria-pressed", "true");
    });
  });

  it.each([
    ["a mouse", "[MouseLeft]"],
    ["a finger", "[TouchA]"],
  ])("takes the next press of %s, which begins after the failure", async (_, keys) => {
    const { server, user, sends, onOpenChange, fail } = await deleting(REFUSED);
    await user.pointer({ keys: keys.replace("]", ">]"), target: save() });
    await fail();
    await user.pointer({ keys: keys.replace("[", "[/"), target: save() });
    await user.pointer({ keys, target: save() });

    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^The allergies and diets were not deleted: this booking changed/);
    expect(server.stored.dietary?.allergens).toEqual(["peanuts", "milk"]);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("takes a press of a screen reader once the failure has been there for a moment", async () => {
    const { sends, fail } = await deleting(REFUSED);
    await fail();
    await wait(600);
    act(() => save().click());
    await waitFor(() => expect(sends()).toHaveLength(2));
  });

  it("still closes with a press on Cancel that began while it saved", async () => {
    const { user, onOpenChange, fail } = await deleting(REFUSED);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    await user.pointer({ keys: "[MouseLeft>]", target: cancel });
    await fail();
    await user.pointer({ keys: "[/MouseLeft]", target: cancel });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("Save, just after a save has failed", () => {
  const START = Date.parse("2026-11-20T20:30:00");
  /** The clock stands still between calls, so no test depends on how fast it runs. */
  const at = (ms: number) => vi.setSystemTime(START + ms);
  const save = () => screen.getByRole("button", { name: /^(Save|Saving…)$/ });
  const KEYS = [["Enter", "Enter"], ["the space bar", " "]] as const;

  /** What a browser does with a key on a button: Enter presses it as it goes down, and the space bar as it comes up. */
  const down = (key: string, repeat = false) => {
    const on = document.activeElement!;
    fireEvent.keyDown(on, { key, repeat });
    if (key === "Enter" && on instanceof HTMLButtonElement) fireEvent.click(on, { detail: 0 });
  };
  const up = (key: string) => {
    const on = document.activeElement!;
    fireEvent.keyUp(on, { key });
    if (key === " " && on instanceof HTMLButtonElement) fireEvent.click(on, { detail: 0 });
  };

  /** Save is pressed and its answer is on its way: `fail` brings it, with a message in the dialog or without one. */
  async function unanswered(kind: "changed" | "lost") {
    vi.useFakeTimers({ toFake: ["Date"], now: START });
    const dialog = await setup(kind === "lost" ? { status: 502 } : undefined);
    if (kind === "changed") dialog.server.change({ commentary: "By the door" });
    await dialog.saveSlowly();
    const fail = async () => {
      await dialog.answer();
      dialog.instant();
      await waitFor(() => expect(save()).not.toHaveAttribute("aria-disabled"));
    };
    return { ...dialog, fail };
  }
  const message = () => screen.getByRole("alert");

  it.each(KEYS)("takes %s at once when it goes down on Save", async (_, key) => {
    const { user, sends, fail } = await unanswered("changed");
    await fail();
    expect(message()).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(save()).toHaveFocus();
    act(() => { down(key); up(key); });
    await waitFor(() => expect(sends()).toHaveLength(2));
  });

  it("takes the space bar that goes down on Save and is held before it comes up", async () => {
    const { sends, fail } = await unanswered("changed");
    await fail();
    act(() => { save().focus(); down(" "); down(" ", true); down(" ", true); });
    expect(sends()).toHaveLength(1);
    act(() => up(" "));
    await waitFor(() => expect(sends()).toHaveLength(2));
  });

  it.each(KEYS)("does not take %s that was down while it saved, however late, and takes the next", async (_, key) => {
    const { sends, fail } = await unanswered("lost");
    act(() => { save().focus(); down(key); });
    await fail();
    at(5_000);
    act(() => save().focus());
    act(() => { down(key, true); down(key, true); up(key); });
    await wait(50);
    expect(sends()).toHaveLength(1);

    act(() => { down(key); up(key); });
    await waitFor(() => expect(sends()).toHaveLength(2));
  });

  it("does not take the repeats of a key that went down somewhere else", async () => {
    const { sends, fail } = await unanswered("changed");
    await fail();
    at(5_000);
    act(() => down("Enter"));
    act(() => { save().focus(); down("Enter", true); up("Enter"); });
    await wait(50);
    expect(sends()).toHaveLength(1);
  });

  it.each([
    ["the message", "changed", message],
    ["the dialog, with no message in it", "lost", () => screen.getByRole("dialog")],
  ] as const)("sends a screen reader whose press does not count back to %s", async (_, kind, there) => {
    const { sends, fail } = await unanswered(kind);
    await fail();
    const read = vi.fn();
    there().addEventListener("focus", read);
    act(() => save().click());
    expect(there()).toHaveFocus();
    // It was there already, and has to come again to be read again.
    expect(read).toHaveBeenCalledOnce();

    act(() => screen.getByRole("button", { name: "Cancel" }).focus());
    act(() => save().click());
    expect(there()).toHaveFocus();
    expect(sends()).toHaveLength(1);

    at(600);
    act(() => save().click());
    await waitFor(() => expect(sends()).toHaveLength(2));
  });

  it("does not take a press of a screen reader for a key that was pressed before it", async () => {
    const { user, sends, fail } = await unanswered("lost");
    await fail();
    await user.type(screen.getByLabelText("Note"), " or the door");
    act(() => { chip("Peanuts").focus(); down(" "); up(" "); });
    act(() => save().click());
    await wait(50);
    expect(sends()).toHaveLength(1);
  });
});
