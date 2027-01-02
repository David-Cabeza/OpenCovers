import { act, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/components/ui/sonner";
import { NavigationProvider } from "@/components/layout/navigation";
import type { Reservation } from "@/lib/api";
import { AT_ONCE } from "@/test/double-tap";
import { faded, fading } from "@/test/fading";
import { fakeBooking } from "@/test/fake-booking";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { EditReservationDialog } from "./edit-reservation-dialog";

const MODIFY_PATH = "/v1/venues/v1/reservations/r1/modify";
const CHANGED = "Not saved: this booking changed while you had it open. Check it and save again.";
const THEIRS = "Anniversary, bring the cake";
const MINE = "Table by the door";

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

const START = Date.parse("2026-11-20T18:00:00");

// The clock stands still but for `later`, so no test depends on how fast it runs.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetApiMocks();
});

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** Long enough for a press to have been sent, and for its answer. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

/** The window open with `MINE` typed in the note. `net` is what the next save meets; with `slow` it waits for `answer`. */
async function setup() {
  fading();
  const server = fakeBooking(BOOKING);
  const api = mockApi({ "GET /v1/venues/v1/config": { body: { dietaryEnabled: false } }, ...server.routes });
  const net: { slow?: boolean; unreachable?: boolean } = {};
  const waiting: (() => void)[] = [];
  const reach = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST" && net.unreachable) {
      net.unreachable = false;
      throw new TypeError("Failed to fetch");
    }
    const res = await reach(input, init);
    if (init?.method === "POST" && net.slow) await new Promise<void>((resolve) => waiting.push(resolve));
    return res;
  });
  function Screen() {
    const [editing, setEditing] = useState<Reservation | null>(BOOKING);
    return <EditReservationDialog venueId="v1" reservation={editing} onOpenChange={(open) => !open && setEditing(null)} />;
  }
  renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <Screen />
    </NavigationProvider>,
  );
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const box = screen.getByRole("dialog");
  const note = screen.getByRole("textbox", { name: "Note" });
  const save = box.querySelector<HTMLButtonElement>("button[type=submit]")!;
  await user.clear(note);
  await user.type(note, MINE);
  later(1000);
  return {
    server,
    user,
    box,
    note,
    save,
    net,
    sends: () => api.calls("POST", MODIFY_PATH).length,
    tap: (target: Element = save) => user.pointer({ keys: "[TouchA]", target }),
    answer: async () => {
      await waitFor(() => expect(waiting).not.toHaveLength(0));
      await act(async () => waiting.splice(0).forEach((resolve) => resolve()));
    },
    refused: async () => {
      expect(await screen.findByRole("alert")).toHaveTextContent(CHANGED);
      await waitFor(() => expect(save).toHaveTextContent("Save"));
    },
    /** Their note is stored, and the window is open with the message and with what was typed. */
    kept: async () => {
      await settled();
      expect(server.stored.commentary).toBe(THEIRS);
      expect(box).toHaveAttribute("data-state", "open");
      expect(screen.getByRole("alert")).toHaveTextContent(CHANGED);
      expect(screen.getByText(`Saved now: ${THEIRS}`)).toBeInTheDocument();
      expect(note).toHaveValue(MINE);
    },
    written: () => waitFor(() => expect(server.stored.commentary).toBe(MINE)),
  };
}

describe("two taps on Save, when somebody else has just written the note", () => {
  it("keeps their note, and takes a tap once there has been time to read the message", async () => {
    const { server, tap, refused, kept, written, sends } = await setup();
    server.change({ commentary: THEIRS });
    await tap();
    await refused();
    await tap();
    await kept();
    later(450);
    await tap();
    await kept();
    expect(sends()).toBe(1);

    later(100);
    await tap();
    await written();
    expect(sends()).toBe(2);
  });

  it("keeps it on a slow network, with a tap while it saves and another as the message comes", async () => {
    const { server, net, save, tap, answer, refused, kept, sends } = await setup();
    server.change({ commentary: THEIRS });
    net.slow = true;
    await tap();
    await waitFor(() => expect(save).toHaveTextContent("Saving…"));
    later(900);
    await tap();
    await answer();
    await refused();
    await tap();
    await kept();
    expect(sends()).toBe(1);
  });

  it("keeps it when an earlier save never arrived and it is sent again with two taps", async () => {
    const { server, net, save, tap, refused, kept, sends } = await setup();
    net.unreachable = true;
    await tap();
    await screen.findByText(/^We do not know if it was saved/);
    await waitFor(() => expect(save).toHaveTextContent("Save"));
    server.change({ commentary: THEIRS });
    later(5000);
    await tap();
    await refused();
    await tap();
    await kept();
    expect(sends()).toBe(1);
  });

  it("keeps it when the finger goes down before the message and comes up after", async () => {
    const { server, net, user, save, tap, answer, refused, kept, sends } = await setup();
    server.change({ commentary: THEIRS });
    net.slow = true;
    await tap();
    await waitFor(() => expect(save).toHaveTextContent("Saving…"));
    await user.pointer({ keys: "[TouchA>]", target: save });
    await answer();
    await refused();
    await user.pointer({ keys: "[/TouchA]", target: save });
    await kept();
    expect(sends()).toBe(1);
  });

  it.each([
    ["Cancel", () => screen.getByRole("button", { name: "Cancel" })],
    ["the cross", () => screen.getByRole("button", { name: "Close" })],
    ["the page beside the window", () => document.querySelector("[data-slot=dialog-overlay]")!],
  ])("keeps the window and what was typed when the second tap lands on %s", async (_, where) => {
    const { server, tap, refused, kept } = await setup();
    server.change({ commentary: THEIRS });
    await tap();
    await refused();
    await tap(where());
    await kept();
  });

  it("keeps it again when they write once more before the save on purpose", async () => {
    const { server, tap, refused, kept, sends } = await setup();
    server.change({ commentary: "For four" });
    await tap();
    await refused();
    server.change({ commentary: THEIRS });
    later(3000);
    await tap();
    await screen.findByText(`Saved now: ${THEIRS}`);
    await refused();
    await tap();
    await kept();
    expect(sends()).toBe(2);
  });

  it("keeps it with the second click of a double one", async () => {
    const { server, save, refused, kept, sends } = await setup();
    server.change({ commentary: THEIRS });
    // In one call, or the second would count as another first click. The refusal comes within the pause.
    await userEvent.setup({ pointerEventsCheck: 0, delay: 100 }).pointer({ keys: "[MouseLeft][MouseLeft]", target: save });
    await refused();
    await kept();
    expect(sends()).toBe(1);
  });
});

describe("Save, as before", () => {
  const [keyboard, reader] = AT_ONCE;
  it.each([
    { ...keyboard, after: 0 },
    { by: "one click of a mouse", answer: async (user: UserEvent, save: HTMLElement) => user.click(save), after: 0 },
    // `useWholePresses` already took no click alone in the first half second.
    { ...reader, after: 500 },
  ])("writes over the other note with $by, $after ms after the message", async ({ answer, after }) => {
    const { server, user, save, tap, refused, written } = await setup();
    server.change({ commentary: THEIRS });
    await tap();
    await refused();
    later(after);
    await answer(user, save);
    await written();
  });

  it("writes once with two taps when nobody else has changed the booking, and closes", async () => {
    const { box, tap, written, sends } = await setup();
    await tap();
    await written();
    await waitFor(() => expect(box).toHaveAttribute("data-state", "closed"));
    await tap();
    await settled();
    await faded();
    expect(sends()).toBe(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
