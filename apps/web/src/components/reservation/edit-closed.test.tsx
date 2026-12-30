import { focusManager } from "@tanstack/react-query";
import { act, configure, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { Reservation } from "@/lib/api";
import type { Dietary } from "@/lib/dietary";
import { fakeBooking } from "@/test/fake-booking";
import { type MockResponse, type RecordedRequest, mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { EditReservationDialog } from "./edit-reservation-dialog";

const MODIFY_PATH = "/v1/venues/v1/reservations/r1/modify";
const NOT_SAVED = "Not saved: this booking changed while you had it open. Its status is now: Cancelled. This can no longer be saved.";
const CLOSED = "This booking can no longer be edited. Its status is now: Cancelled.";
const DELETED = "Allergies and diets deleted";
const DELETE = "Delete allergies and diets";
const UNSURE = /^We do not know if it was saved/;

const recorded = (...allergens: Dietary["allergens"]): Dietary => ({ allergens, diets: [], note: "", consented: true, recordedAt: "", recordedBy: null, consentVersion: null });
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
  dietary: recorded("peanuts"),
};

// As main.tsx renders the app: whatever runs twice there must say things once.
beforeAll(() => configure({ reactStrictMode: true }));
afterAll(() => configure({ reactStrictMode: false }));
afterEach(() => {
  focusManager.setFocused(undefined);
  resetApiMocks();
});

type Answer = "now" | "lost" | "lost before";

async function setup(over: Partial<Reservation> = {}) {
  const booking = { ...BOOKING, ...over };
  const server = fakeBooking(booking);
  const api = mockApi({ "GET /v1/venues/v1/config": { body: { dietaryEnabled: true } }, ...server.routes });
  const reach = globalThis.fetch;
  // What happens to each save, in order: held until it is let go, and then answered, or lost after or before it is written.
  const held: ((how: Answer) => void)[] = [];
  const net = { hold: false };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST" || !net.hold) return reach(input, init);
    const how = await new Promise<Answer>((resolve) => held.push(resolve));
    if (how === "lost before") throw new TypeError("Failed to fetch");
    const res = await reach(input, init);
    if (how === "lost") throw new TypeError("Failed to fetch");
    return res;
  });
  const onOpenChange = vi.fn();
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <EditReservationDialog venueId="v1" reservation={booking} onOpenChange={onOpenChange} />
    </NavigationProvider>,
  );
  await screen.findByRole("textbox", { name: "Note" });
  await screen.findByText("Allergies and diets, guest, rating and note");
  const user = userEvent.setup();
  /** Somebody else changes the booking, and this screen hears of it as it does when its tab is looked at again. */
  const elsewhere = async (changes: Partial<Reservation>) => {
    server.change(changes);
    await hear();
  };
  const letGo = async (how: Answer) => {
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    await act(async () => held.shift()!(how));
  };
  return { server, api, user, onOpenChange, elsewhere, net, letGo, sent: () => api.calls("POST", MODIFY_PATH).map((r) => r.body) };
}

const hear = () =>
  act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
const button = (name: string) => screen.getByRole("button", { name });
const save = () => button("Save");
const field = (name: string) => screen.getByRole("textbox", { name });
const fields = () => {
  const dialog = within(screen.getByRole("dialog"));
  return [...dialog.getAllByRole("textbox"), ...dialog.getAllByRole("combobox"), button("Peanuts"), button("Vegan")];
};
const allOff = () => fields().forEach((one) => expect(one).toBeDisabled());

describe("a booking that somebody else closes while it is open here", () => {
  it.each([
    ["cancelled", "Cancelled"],
    ["no_show", "No-show"],
  ])("turns every field off when it is %s, says so, and leaves only the deletion of what was recorded", async (status, label) => {
    const { server, api, user, onOpenChange, elsewhere } = await setup();
    await elsewhere({ status });

    expect(await screen.findByRole("alert")).toHaveTextContent(`This booking can no longer be edited. Its status is now: ${label}.`);
    allOff();
    expect(save()).toBeDisabled();
    expect(button("Cancel")).toBeEnabled();

    await user.click(button(DELETE));
    expect(screen.getByText("Saving deletes the allergies and diets recorded for this reservation.")).toBeInTheDocument();
    expect(server.stored.dietary).toBeDefined();
    await user.click(save());

    expect(await screen.findByText(DELETED)).toHaveFocus();
    expect(server.stored.dietary).toBeUndefined();
    expect(api.calls("POST", MODIFY_PATH).map((r) => r.body)).toEqual([{ dietary: null, version: 2 }]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByText("Reservation updated")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: DELETE })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Peanuts" })).not.toBeInTheDocument();
    expect(button("Add allergies or diets")).toBeDisabled();
    expect(field("Note")).toBeDisabled();
    expect(save()).toBeDisabled();
  });

  it("puts back what was recorded when the deletion is pressed again, and deletes nothing", async () => {
    const { user, elsewhere, sent } = await setup();
    await elsewhere({ status: "cancelled" });
    await user.click(button(DELETE));
    expect(button(DELETE)).toHaveAttribute("aria-pressed", "true");
    await user.click(button(DELETE));
    expect(button("Peanuts")).toHaveAttribute("aria-pressed", "true");
    expect(save()).toBeDisabled();
    expect(sent()).toEqual([]);
  });

  it("offers no deletion when nothing was recorded", async () => {
    const { elsewhere } = await setup({ dietary: undefined });
    await elsewhere({ status: "cancelled" });
    expect(await screen.findByRole("alert")).toHaveTextContent(CLOSED);
    expect(screen.queryByRole("button", { name: DELETE })).not.toBeInTheDocument();
    expect(button("Add allergies or diets")).toBeDisabled();
    expect(save()).toBeDisabled();
  });

  it("leaves a booking that others change, and that can still be edited, as it was", async () => {
    const { elsewhere } = await setup();
    await elsewhere({ status: "seated", commentary: "By the door" });
    expect(field("Note")).toHaveValue("Window seat");
    expect(field("Note")).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("what was entered when the booking is closed", () => {
  it.each([
    ["a note", async (user: ReturnType<typeof userEvent.setup>) => user.type(field("Note"), " please")],
    ["an allergy", async (user: ReturnType<typeof userEvent.setup>) => user.click(button("Eggs"))],
  ])("is not saved, and the window says so, for %s", async (_, enter) => {
    const { server, user, elsewhere, sent } = await setup();
    await enter(user);
    await elsewhere({ status: "cancelled" });

    expect(await screen.findByRole("alert")).toHaveTextContent(NOT_SAVED);
    allOff();
    expect(save()).toBeDisabled();
    expect(sent()).toEqual([]);
    expect(server.stored).toMatchObject({ commentary: "Window seat", dietary: { allergens: ["peanuts"] } });
  });

  it("is still said to be unsaved when the allergies are deleted", async () => {
    const { server, user, elsewhere } = await setup();
    await user.type(field("Note"), " please");
    await elsewhere({ status: "cancelled" });
    await user.click(button(DELETE));
    await user.click(save());

    expect(await screen.findByText(/^The allergies and diets were deleted\. Your other changes were not saved\./)).toHaveFocus();
    expect(server.stored).toMatchObject({ commentary: "Window seat", dietary: undefined });
    expect(screen.queryByText("Reservation updated")).not.toBeInTheDocument();
  });

  it("is not called unsaved for a field that somebody else changed and nobody touched here", async () => {
    const { elsewhere } = await setup();
    await elsewhere({ status: "cancelled", commentary: "By the door" });
    expect(await screen.findByRole("alert")).toHaveTextContent(CLOSED);
    expect(field("Note")).toHaveValue("By the door");
  });

  it("turns the fields off as well when it is Save that finds the booking closed", async () => {
    const { server, user } = await setup();
    server.change({ status: "cancelled" });
    await user.type(field("Note"), " please");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(NOT_SAVED);
    allOff();
    expect(button(DELETE)).toBeEnabled();
  });
});

describe("a booking that is closed while a save is on its way", () => {
  async function saving() {
    const dialog = await setup();
    dialog.net.hold = true;
    await dialog.user.type(field("Note"), " please");
    await dialog.user.click(save());
    return dialog;
  }

  it("says that it was saved when the save came first", async () => {
    const { server, letGo, onOpenChange, elsewhere } = await saving();
    await letGo("now");
    await elsewhere({ status: "cancelled" });
    expect(await screen.findByText("Reservation updated")).toBeInTheDocument();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(server.stored.commentary).toBe("Window seat please");
    expect(screen.queryByText(/^Not saved/)).not.toBeInTheDocument();
  });

  it("says that it was not saved when it was closed first", async () => {
    const { server, letGo, elsewhere, onOpenChange } = await saving();
    await elsewhere({ status: "cancelled" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await letGo("now");
    expect(await screen.findByRole("alert")).toHaveTextContent(NOT_SAVED);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    allOff();
    expect(server.stored.commentary).toBe("Window seat");
    expect(screen.queryByText("Reservation updated")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it.each([
    ["was written", "lost", "Window seat please"],
    ["was not written", "lost before", "Window seat"],
  ] as const)("settles a save whose answer is lost and that %s", async (_, how, stored) => {
    const { server, letGo, elsewhere } = await saving();
    await letGo(how);
    expect(await screen.findByText(UNSURE)).toBeInTheDocument();
    await elsewhere({ status: "cancelled" });

    await waitFor(() => expect(screen.queryByText(UNSURE)).not.toBeInTheDocument());
    allOff();
    expect(server.stored.commentary).toBe(stored);
    if (how === "lost") {
      expect(await screen.findByText("Reservation updated")).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(CLOSED);
    } else {
      expect(screen.getByRole("alert")).toHaveTextContent(NOT_SAVED);
      expect(screen.queryByText("Reservation updated")).not.toBeInTheDocument();
    }
  });
});

describe("a deletion whose answer is lost, on a closed booking", () => {
  it.each(["lost", "lost before"] as const)("ends deleted when it is repeated (%s), with no error left", async (how) => {
    const { server, user, elsewhere, net, letGo, api } = await setup();
    await elsewhere({ status: "cancelled" });
    // The read that follows a lost answer does not come either.
    const reach = globalThis.fetch;
    let cut = true;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (cut && !init?.method && String(input).endsWith("/reservations/r1")) throw new TypeError("Failed to fetch");
      return reach(input, init);
    });
    net.hold = true;
    await user.click(button(DELETE));
    await user.click(save());
    await letGo(how);
    expect(await screen.findByText(UNSURE)).toBeInTheDocument();

    cut = false;
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await letGo("now");
    expect(await screen.findByText(DELETED)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(UNSURE)).not.toBeInTheDocument());
    expect(server.stored.dietary).toBeUndefined();
    const keys = api.calls("POST", MODIFY_PATH).map((r) => r.headers["Idempotency-Key"]);
    expect(new Set(keys).size).toBe(1);
  });

  it("says that it was deleted as soon as the booking is read, with nothing to repeat", async () => {
    const { user, elsewhere, net, letGo } = await setup();
    await elsewhere({ status: "cancelled" });
    net.hold = true;
    await user.click(button(DELETE));
    await user.click(save());
    await letGo("lost");
    expect(await screen.findByText(DELETED)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(UNSURE)).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: DELETE })).not.toBeInTheDocument();
  });
});

describe("a booking that is opened again", () => {
  const CHECK = "Not saved: this booking changed while you had it open. Check it and save again.";
  const UNSAVED = "Not saved: this booking changed while you had it open.";
  const GONE = "Your change to the allergies and diets is no longer in this window. Enter it again if it is still needed.";
  const OTHER = "The guest details of this booking changed while you had it open, and it may be somebody else. Check the name before you enter anything.";
  const OTHER_ENTERED =
    "Not saved: the guest details of this booking changed while you had it open, and it may be somebody else. What you entered is no longer in this window. Check the name before you enter anything.";
  type Dialog = Awaited<ReturnType<typeof setup>>;

  /** Somebody else marks it as a no-show and undoes it, with what else they change before the undo is read. */
  async function markAndUndo({ elsewhere }: Dialog, changes: Partial<Reservation> = {}) {
    await elsewhere({ status: "no_show" });
    allOff();
    await elsewhere({ status: "booked", ...changes });
    await waitFor(() => expect(field("Note")).toBeEnabled());
  }
  /** The whole of what the window says, read out and with the focus on it. */
  const says = (text: string) => {
    expect(screen.getByRole("alert").textContent).toBe(text);
    expect(screen.getByRole("alert")).toHaveFocus();
  };
  const silent = () => expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  it("turns the fields on with what was typed still in its field, saves nothing by itself and asks to check it", async () => {
    const dialog = await setup();
    const { server, user, sent } = dialog;
    await user.type(field("Note"), " please");
    await markAndUndo(dialog, { rating: 2 });

    says(CHECK);
    expect(field("Note")).toHaveValue("Window seat please");
    expect(screen.getByRole("combobox", { name: "Rating" })).toHaveTextContent("2");
    expect(screen.queryByText(/^Saved now/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: DELETE })).not.toBeInTheDocument();
    expect(sent()).toEqual([]);

    await user.click(save());
    await waitFor(() => expect(server.stored.commentary).toBe("Window seat please"));
    expect(sent()).toEqual([{ commentary: "Window seat please", version: 3 }]);
    expect(server.stored.rating).toBe(2);
  });

  it("shows what was typed and what is stored in a field that the other person changed too", async () => {
    const dialog = await setup();
    await dialog.user.type(field("Note"), " please");
    await markAndUndo(dialog, { commentary: "By the door" });

    says(CHECK);
    expect(field("Note")).toHaveValue("Window seat please");
    expect(field("Note")).toHaveAccessibleDescription(/Saved now: By the door/);
  });

  it.each<[string, (user: Dialog["user"]) => Promise<void>]>([
    ["an allergy", (user) => user.click(button("Eggs"))],
    ["a diet", (user) => user.click(button("Vegan"))],
    ["the allergy detail", (user) => user.type(field("Other allergy or diet detail"), "Onion")],
    ["the last allergy taken off", (user) => user.click(button("Peanuts"))],
  ])("goes back to the allergies and diets that are stored and says so, for %s", async (_, enter) => {
    const dialog = await setup();
    await enter(dialog.user);
    await markAndUndo(dialog, { dietary: recorded("peanuts", "milk") });

    says(`${UNSAVED} ${GONE}`);
    expect(button("Peanuts")).toHaveAttribute("aria-pressed", "true");
    expect(button("Milk (including lactose)")).toHaveAttribute("aria-pressed", "true");
    expect(button("Eggs")).toHaveAttribute("aria-pressed", "false");
    expect(button("Vegan")).toHaveAttribute("aria-pressed", "false");
    expect(field("Other allergy or diet detail")).toHaveValue("");
    expect(screen.queryByText(/^Saving deletes/)).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("drops a deletion that was chosen and not saved, and says so", async () => {
    const { server, user, elsewhere, sent } = await setup();
    await elsewhere({ status: "no_show" });
    await user.click(button(DELETE));
    await elsewhere({ status: "booked" });

    await waitFor(() => expect(field("Note")).toBeEnabled());
    says(`${UNSAVED} ${GONE}`);
    expect(button("Peanuts")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/^Saving deletes/)).not.toBeInTheDocument();
    expect(sent()).toEqual([]);
    expect(server.stored.dietary?.allergens).toEqual(["peanuts"]);
  });

  it("keeps the note and drops the allergy when both were entered, and says both", async () => {
    const dialog = await setup();
    await dialog.user.type(field("Note"), " please");
    await dialog.user.click(button("Eggs"));
    await markAndUndo(dialog);

    says(`${CHECK} ${GONE}`);
    expect(field("Note")).toHaveValue("Window seat please");
    expect(button("Eggs")).toHaveAttribute("aria-pressed", "false");
    await dialog.user.click(save());
    await waitFor(() => expect(dialog.sent()).toEqual([{ commentary: "Window seat please", version: 3 }]));
  });

  const guest = { guestId: "g1", name: "Ana", contact: "600111222", consent: "unknown" as const };
  const CHANGED_GUEST: [string, Partial<Reservation["guest"]>][] = [
    ["another name on the same phone", { name: "Luis" }],
    ["one letter of the name", { name: "Anna" }],
    ["one digit of the phone", { contact: "600111223" }],
    ["another guest record", { guestId: "g2" }],
    ["no guest record any more", { guestId: undefined }],
    ["everything erased", { guestId: undefined, name: "", contact: "" }],
  ];

  it.each(CHANGED_GUEST)("keeps nothing that was entered when the guest may be another, and says so: %s", async (_, other) => {
    const dialog = await setup({ guest });
    const { server, user, sent } = dialog;
    await user.type(field("Note"), " please");
    await user.type(field("Guest name"), " Ruiz");
    await user.click(button("Eggs"));
    await markAndUndo(dialog, { guest: { ...guest, ...other }, dietary: recorded("milk"), commentary: "" });

    says(OTHER_ENTERED);
    const now = { ...guest, ...other };
    expect(field("Guest name")).toHaveValue(now.name);
    expect(field("Contact")).toHaveValue(now.contact);
    expect(field("Note")).toHaveValue("");
    expect(button("Eggs")).toHaveAttribute("aria-pressed", "false");
    expect(button("Milk (including lactose)")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/^Saved now/)).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(now.name ? `Update the details recorded for ${now.name}.` : "Update the details recorded for this reservation.");
    expect(sent()).toEqual([]);

    // Nothing of it is left to be saved either.
    await user.click(save());
    expect(dialog.onOpenChange).toHaveBeenCalledWith(false);
    expect(sent()).toEqual([]);
    expect(server.stored.commentary).toBe("");
  });

  it.each(CHANGED_GUEST)("warns when the guest may be another, also with nothing entered: %s", async (_, other) => {
    const dialog = await setup({ guest });
    await markAndUndo(dialog, { guest: { ...guest, ...other } });
    says(OTHER);
    expect(field("Guest name")).toHaveValue({ ...guest, ...other }.name);
  });

  it("counts a guest that changed while the booking was closed", async () => {
    const { user, elsewhere } = await setup({ guest });
    await user.type(field("Note"), " please");
    await elsewhere({ status: "no_show", guest: { ...guest, name: "Luis" } });
    await elsewhere({ status: "booked" });
    await waitFor(() => expect(field("Note")).toBeEnabled());
    says(OTHER_ENTERED);
    expect(field("Note")).toHaveValue("Window seat");
  });

  it("turns the fields on with what is stored and says nothing when nothing was entered", async () => {
    const dialog = await setup();
    await markAndUndo(dialog, { rating: 2, commentary: "By the door", dietary: recorded("milk") });
    silent();
    expect(field("Note")).toHaveValue("By the door");
    expect(button("Milk (including lactose)")).toHaveAttribute("aria-pressed", "true");
    expect(button("Peanuts")).toHaveAttribute("aria-pressed", "false");
    // What is typed from here on is compared with that.
    await dialog.user.type(field("Note"), "!");
    expect(screen.queryByText(/^Saved now/)).not.toBeInTheDocument();
  });

  it.each<[string, (user: Dialog["user"]) => Promise<void>, Partial<Reservation>, string]>([
    ["a note", (user) => user.type(field("Note"), " please"), {}, CHECK],
    ["an allergy", (user) => user.click(button("Eggs")), {}, `${UNSAVED} ${GONE}`],
    [
      "both",
      async (user) => {
        await user.type(field("Note"), " please");
        await user.click(button("Eggs"));
      },
      {},
      `${CHECK} ${GONE}`,
    ],
    ["a note for a guest that may be another", (user) => user.type(field("Note"), " please"), { guest: { name: "Luis" } }, OTHER_ENTERED],
    ["nothing, and a guest that may be another", async () => {}, { guest: { name: "Luis" } }, OTHER],
  ])("says and keeps the same after two rounds as after one, with %s", async (_, enter, changes, text) => {
    const dialog = await setup();
    await enter(dialog.user);
    await markAndUndo(dialog, changes);
    says(text);
    const note = (field("Note") as HTMLTextAreaElement).value;

    await markAndUndo(dialog);
    says(text);
    expect(field("Note")).toHaveValue(note);
    expect(button("Eggs")).toHaveAttribute("aria-pressed", "false");
    expect(button("Peanuts")).toHaveAttribute("aria-pressed", "true");
    expect(dialog.sent()).toEqual([]);
  });

  it("says nothing after two rounds with nothing entered", async () => {
    const dialog = await setup();
    await markAndUndo(dialog);
    await markAndUndo(dialog);
    silent();
  });

  it("keeps what was typed when the answer to a deletion finds the booking opened again", async () => {
    const { server, user, elsewhere, net, letGo, sent } = await setup();
    await user.type(field("Note"), " please");
    await elsewhere({ status: "no_show" });
    net.hold = true;
    await user.click(button(DELETE));
    await user.click(save());
    server.change({ status: "booked" });
    await letGo("now");

    await waitFor(() => expect(field("Note")).toBeEnabled());
    expect(screen.getByRole("alert")).toHaveTextContent(/^Nothing was saved: this booking changed while you had it open\. You can save your other changes again/);
    expect(field("Note")).toHaveValue("Window seat please");
    expect(sent()).toEqual([{ dietary: null, version: 2 }]);
    expect(server.stored.dietary).toEqual(BOOKING.dietary);
  });

  it("leaves the focus with whoever is typing once the fields are on, whatever is read next", async () => {
    const dialog = await setup();
    const { user, elsewhere } = dialog;
    await user.type(field("Note"), " please");
    await markAndUndo(dialog);
    says(CHECK);

    await user.click(field("Contact"));
    await user.keyboard("12");
    await elsewhere({ rating: 2 });
    expect(field("Contact")).toHaveFocus();
    await user.keyboard("34");
    expect(field("Contact")).toHaveValue("jane@example.com1234");
    expect(screen.getByRole("alert").textContent).toBe(CHECK);
  });

  it.each([
    ["Enter", "{Enter>}", "{/Enter}"],
    ["the space bar", "[Space>]", "[/Space]"],
  ])("presses no button with %s when it is down as the focus moves to the message", async (_, down, up) => {
    const { server, user, elsewhere, sent, onOpenChange } = await setup();
    await user.type(field("Note"), " please");
    await user.keyboard(down);
    await elsewhere({ status: "no_show" });
    expect(screen.getByRole("alert")).toHaveFocus();
    await user.keyboard(up);
    expect(button(DELETE)).toHaveAttribute("aria-pressed", "false");

    act(() => button("Cancel").focus());
    await user.keyboard("[ShiftLeft>]");
    await elsewhere({ status: "booked" });
    await waitFor(() => expect(field("Note")).toBeEnabled());
    says(CHECK);
    await user.keyboard("[/ShiftLeft]{Enter} ");
    expect(sent()).toEqual([]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(server.stored.commentary).toBe("Window seat");
  });

  it("does not take a press on Save that began while the booking was closed", async () => {
    const { user, elsewhere, sent, onOpenChange } = await setup();
    await user.type(field("Note"), " please");
    await elsewhere({ status: "no_show" });
    await user.click(button(DELETE));
    await user.pointer({ keys: "[MouseLeft>]", target: save() });
    await elsewhere({ status: "booked" });
    await waitFor(() => expect(field("Note")).toBeEnabled());
    await user.pointer({ keys: "[/MouseLeft]", target: save() });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
    expect(sent()).toEqual([]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(field("Note")).toHaveValue("Window seat please");
  });
});

describe("a closed booking with a keyboard and a screen reader", () => {
  it("moves the focus from a field that goes off to the reason, and Tab reaches the deletion and the buttons", async () => {
    const { user, elsewhere } = await setup();
    await user.click(field("Guest name"));
    await elsewhere({ status: "cancelled" });

    expect(await screen.findByRole("alert")).toHaveFocus();
    const seen: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      await user.tab();
      seen.push(document.activeElement!.textContent);
    }
    expect(seen).toEqual([DELETE, "Cancel", "Close", DELETE]);
    await user.keyboard("{Enter}");
    expect(button(DELETE)).toHaveAttribute("aria-pressed", "true");
    await user.tab({ shift: true });
    expect(button("Close")).toHaveFocus();
    await user.tab({ shift: true });
    expect(save()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(DELETED)).toHaveFocus();
  });

  it("leaves the focus where it was when it was not on a field, and says why the rest is off", async () => {
    const { elsewhere } = await setup();
    act(() => button("Cancel").focus());
    await elsewhere({ status: "cancelled" });
    expect(await screen.findByRole("alert")).toHaveTextContent(CLOSED);
    expect(button("Cancel")).toHaveFocus();
    expect(button(DELETE)).toHaveAccessibleDescription(CLOSED);
    expect(field("Note").closest("fieldset")).toHaveAccessibleDescription(CLOSED);
  });
});
