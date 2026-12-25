import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/components/ui/sonner";
import { SLOW_MS } from "@/hooks/use-keyed-write";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";
import { NewReservationDialog } from "./new-reservation-dialog";
import { WalkInDialog } from "./walk-in-dialog";

const TABLES = [
  { id: "t1", name: "Table 1", seats: 2, zone: "main", shape: "round", posX: 0, posY: 0, rotation: 0 },
  { id: "t2", name: "Table 2", seats: 4, zone: "main", shape: "round", posX: 0, posY: 0, rotation: 0 },
];

type Answer = "lost" | "saved" | { status: number; code: string };
type Held = { answer: Answer; until: Promise<void> };

/** Holds an answer back until `release`. */
function held(answer: Answer) {
  let release = () => {};
  const until = new Promise<void>((resolve) => (release = resolve));
  return { answer: { answer, until }, release: () => act(async () => release()) };
}

/** An engine that keeps one booking for each key, as the real one does, and whose answers can be late or get lost. */
function engine(path: string, answers: (Answer | Held)[]) {
  const booked = new Map<string, Record<string, unknown>>();
  const agenda: unknown[] = [];
  let wait: Promise<void> | undefined;
  const api = mockApi({
    "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
    "GET /v1/venues/v1/agenda": () => ({ body: { reservations: agenda } }),
    [`POST ${path}`]: ({ headers, body }: RecordedRequest) => {
      const next = answers.shift() ?? "saved";
      const answer = typeof next === "object" && "until" in next ? next.answer : next;
      wait = typeof next === "object" && "until" in next ? next.until : undefined;
      if (typeof answer === "object") return { status: answer.status, body: { code: answer.code } };
      const key = headers["Idempotency-Key"];
      const sent = body as { tables?: string[] };
      if (!booked.has(key)) {
        booked.set(key, { id: `r${booked.size + 1}`, status: "booked", tables: sent.tables ?? ["t1"], sent });
      }
      if (answer === "lost") throw new TypeError("Failed to fetch");
      return { body: booked.get(key) };
    },
  });
  const answered = globalThis.fetch;
  vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
    wait = undefined;
    const result = answered(...args);
    const until = wait;
    return until ? result.catch((err) => err).then(async (r) => (await until, r instanceof Error ? Promise.reject(r) : r)) : result;
  });
  return { api, booked, agenda, keys: () => api.calls("POST", path).map((r) => r.headers["Idempotency-Key"]) };
}

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}
const DIALOGS = [
  {
    what: "new reservation",
    path: "/v1/venues/v1/reservations",
    button: "Create reservation",
    busy: "Creating…",
    details: "2 guests · Friday, November 20 at 20:30",
    failed: "Could not create the reservation.",
    done: "Reservation created",
    Dialog: ({ open, onOpenChange }: DialogProps) => (
      <NewReservationDialog
        venueId="v1"
        dayChangeTime="05:00"
        night="2026-11-20"
        date="2026-11-20"
        time="20:30"
        partySize={2}
        open={open}
        onOpenChange={onOpenChange}
      />
    ),
  },
  {
    what: "walk-in",
    path: "/v1/venues/v1/reservations/walk-in",
    button: "Seat guest",
    busy: "Seating…",
    details: "2 guests · 21:40",
    failed: "Could not seat the guest.",
    done: "Guest seated",
    Dialog: ({ open, onOpenChange }: DialogProps) => <WalkInDialog venueId="v1" open={open} onOpenChange={onOpenChange} />,
  },
];

const LOST = /We do not know if it was saved: .*again without changing anything: it is the same one, not another/;
const CLOSED = /We do not know if it was saved: .*press “Send again”/;
const SLOW = /This is taking long, and we do not know yet if it was saved/;
const TWIN_SAVED = /We do not know if it was saved: .*is already saved/;
const TWIN_SENT = /We do not know if it was saved: .*was sent too, also without confirmation/;
const ANY_DOUBT = /we do not know/i;
/** The messages on the screen that say `text`, without those on their way out, which stay in the page for a moment. */
const messages = (text: RegExp) =>
  [...document.querySelectorAll("[data-sonner-toast][data-removed=false]")].filter((m) => text.test(m.textContent!));
/** What the close button of a message does. The messages of these tests are drawn without one. */
const takeAway = (text: RegExp) => {
  const shown = toast.getToasts().find((one) => "title" in one && text.test(String(one.title)))!;
  act(() => void toast.dismiss(shown.id));
};
/** Longer than a message takes to start leaving, so that one still there is one that stays. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));

const screenIs = (device: "phone" | "tablet") =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: device === "tablet",
    query,
    addEventListener() {},
    removeEventListener() {},
  }));

/** Unmounts first, because a dialog that goes away with a booking in doubt leaves its message on the screen. */
function reset() {
  cleanup();
  resetApiMocks();
}

describe.each(DIALOGS)("$what, when the answer gets lost", ({ path, button, busy, details, failed, done, Dialog }) => {
  // Only the date stands still. A walk-in is named by the time it was sent.
  beforeEach(() => void vi.setSystemTime(new Date(2026, 10, 20, 21, 40)));
  afterEach(() => {
    cleanup();
    // jsdom draws its animation frames with these timers: one left waiting would stop every message from leaving.
    if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
    vi.useRealTimers();
    reset();
  });

  function setup(...answers: (Answer | Held)[]) {
    const server = engine(path, answers);
    function Screen() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <Dialog open={open} onOpenChange={setOpen} />
        </>
      );
    }
    const { queryClient, unmount } = renderWithApp(<Screen />);
    // Radix turns pointer events off on <body>; the stylesheet that turns them back on for messages is not loaded here.
    const user = userEvent.setup({ pointerEventsCheck: 0, advanceTimers: (ms) => vi.isFakeTimers() && vi.advanceTimersByTime(ms) });
    const name = () => screen.getByLabelText("Guest name");
    return {
      ...server,
      user,
      name,
      queryClient,
      unmount,
      press: () => user.click(screen.getByRole("button", { name: button })),
      again: () => user.click(screen.getByRole("button", { name: "Send again" })),
      close: () => user.click(screen.getByRole("button", { name: "Cancel" })),
      reopen: async (guest?: string) => {
        await user.click(screen.getByRole("button", { name: "Open" }));
        if (guest) await user.type(name(), guest);
      },
    };
  }

  it("sends the same key on the second press, so one booking exists", async () => {
    const { user, name, press, keys, booked } = setup("lost");
    await user.type(name(), "Jane");
    await press();
    const warning = await screen.findByText(LOST);
    expect(warning).toHaveTextContent(`Jane · ${details}. Press “${button}” again`);
    expect(warning).toHaveTextContent("the agenda");
    expect(screen.queryByText(failed)).not.toBeInTheDocument();
    // The dialog has the button; a second one here could close it over details that changed.
    expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
    await press();

    expect(await screen.findByText("Confirmed: it was saved.")).toBeInTheDocument();
    expect(keys()).toEqual([keys()[0], keys()[0]]);
    expect(booked.size).toBe(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await settle();
    expect(messages(ANY_DOUBT)).toEqual([]);
  });

  it("reads the screens again, because it may be there", async () => {
    const { press, queryClient } = setup("lost");
    queryClient.setQueryData(["agenda", "v1", "2020-01-01"], { reservations: [] });
    await press();
    await screen.findByText(LOST);
    expect(queryClient.getQueryState(["agenda", "v1", "2020-01-01"])?.isInvalidated).toBe(true);
  });

  it("reads the screens again once it is saved", async () => {
    const { press, queryClient } = setup("saved");
    queryClient.setQueryData(["agenda", "v1", "2020-01-01"], { reservations: [] });
    await press();
    await screen.findByText(done);
    expect(queryClient.getQueryState(["agenda", "v1", "2020-01-01"])?.isInvalidated).toBe(true);
  });

  it("books what changed under a new key, and what was sent first under its own", async () => {
    const { user, name, press, keys, booked } = setup("lost", { status: 409, code: "guest_booking_limit" });
    await user.type(name(), "Jane");
    await press();
    await screen.findByText(LOST);
    await user.type(name(), " Doe");
    await press();
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).not.toBe(keys()[0]);
    // The refusal was of the second booking. The first is still in doubt.
    await settle();
    expect(messages(LOST)).toHaveLength(1);

    await user.clear(name());
    await user.type(name(), "Jane");
    await press();
    await screen.findByText(/^Confirmed/);
    expect(keys()[2]).toBe(keys()[0]);
    expect(booked.size).toBe(1);
  });

  it("takes details corrected in the same dialog for the same booking, whatever changed", async () => {
    const { user, name, press } = setup("lost");
    await user.type(name(), "Ana");
    await press();
    await screen.findByText(LOST);
    await user.clear(name());
    await user.type(name(), "Eva");
    await press();
    await screen.findByText(done);
    expect(await screen.findByText(TWIN_SAVED)).toHaveTextContent(`Ana · ${details}. Another`);
    await settle();
    expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
  });

  it("sends one key for two presses before anything comes back, and says it once", async () => {
    const { keys, booked } = setup();
    const form = screen.getByRole("button", { name: button }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
    expect(booked.size).toBe(1);
    await settle();
    expect(screen.getAllByText(done)).toHaveLength(1);
  });

  it("says nothing more when another send of the same booking was already answered", async () => {
    const first = held("lost");
    const { keys } = setup(first.answer);
    const form = screen.getByRole("button", { name: button }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(await screen.findByText(done)).toBeInTheDocument();
    expect(keys()).toHaveLength(2);
    await first.release();
    await settle();
    expect(messages(ANY_DOUBT)).toEqual([]);
  });

  it("does not call slow a send whose booking was already confirmed by another", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const second = held("saved");
    setup("saved", second.answer);
    const form = screen.getByRole("button", { name: button }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await screen.findByText(done);
    await act(async () => vi.advanceTimersByTime(SLOW_MS + 500));
    expect(messages(ANY_DOUBT)).toEqual([]);
    await second.release();
  });

  it("does not call refused a booking that another send may still save", async () => {
    const second = held("saved");
    setup({ status: 409, code: "guest_booking_limit" }, second.answer);
    const form = screen.getByRole("button", { name: button }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(messages(ANY_DOUBT)).toHaveLength(1));
    await second.release();
    expect(await screen.findByText(/^Confirmed/)).toBeInTheDocument();
  });

  describe("once the dialog is closed", () => {
    it("sends the booking in doubt again from its message, and leaves one", async () => {
      const { user, name, press, close, again, keys, booked } = setup("lost", "lost");
      await user.type(name(), "Jane");
      await press();
      await screen.findByText(LOST);
      await close();
      const warning = await screen.findByText(CLOSED);
      expect(warning).toHaveTextContent(`Jane · ${details}.`);
      expect(warning).toHaveTextContent("Look in the agenda: if it is already there, remove this message. If it is not, press “Send again”.");
      await waitFor(() => expect(messages(LOST)).toEqual([]));
      await again();
      await waitFor(() => expect(keys()).toHaveLength(2));
      await screen.findByText(CLOSED);
      await again();

      expect(await screen.findByText(/^Confirmed/)).toBeInTheDocument();
      expect(messages(/^Confirmed/)[0]).toHaveTextContent(`Jane · ${details}`);
      expect(new Set(keys())).toEqual(new Set([keys()[0]]));
      expect(booked.size).toBe(1);
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
    });

    it("brings the message in doubt in front of a refusal that came after it, on a phone", async () => {
      screenIs("phone");
      const { user, name, press, close } = setup("lost", { status: 409, code: "guest_booking_limit" });
      await press();
      await screen.findByText(LOST);
      await user.type(name(), "Berta");
      await press();
      const front = () => messages(/./).filter((m) => m.getAttribute("data-front") === "true");
      await waitFor(() => expect(messages(/./)).toHaveLength(2));
      expect(front()[0]).not.toHaveTextContent(ANY_DOUBT);
      await close();
      await waitFor(() => expect(front()[0]).toHaveTextContent(CLOSED));
      await settle();
      expect(messages(ANY_DOUBT)).toHaveLength(1);
    });

    it.each([
      [401, "unauthorized", 2],
      [429, "rate_limited", 2],
      [503, "venue_busy", 1],
    ])("offers to send it again after a %s, which says nothing of the first send", async (status, code, shown) => {
      const { press, close, again, keys, booked } = setup("lost", { status, code });
      await press();
      await screen.findByText(LOST);
      await close();
      await screen.findByText(CLOSED);
      await again();
      await waitFor(() => expect(keys()).toHaveLength(2));
      await settle();
      expect(messages(CLOSED)).toHaveLength(1);
      expect(messages(/./)).toHaveLength(shown);
      await again();
      await screen.findByText(/^Confirmed/);
      expect(new Set(keys()).size).toBe(1);
      expect(booked.size).toBe(1);
    });

    it("makes another booking of the same details typed again, and no longer offers to send the first", async () => {
      const { user, name, press, close, reopen, booked } = setup({ status: 502, code: "error" });
      await user.type(name(), "Ana");
      await press();
      await screen.findByText(LOST);
      await close();
      await screen.findByText(CLOSED);
      await reopen("Ana");
      await press();
      await screen.findByText(done);
      expect(booked.size).toBe(1);
      const message = await screen.findByText(TWIN_SAVED);
      expect(message).toHaveTextContent(`Another one that may be the same is already saved: Ana · ${details}`);
      expect(message).toHaveTextContent("Look in the agenda: if one is missing, make it again; if there is one too many, cancel it.");
      expect(messages(CLOSED)).toEqual([]);
      expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();

      // A second party that is really the same can still be booked, and it is not held back.
      await reopen("Ana");
      await press();
      await waitFor(() => expect(booked.size).toBe(2));
    });

    it.each([
      ["written longer", "Ana", "ANA López", true],
      ["written with other accents", "José", "jose", true],
      ["left out, for the same size", "Ana", "", true],
      ["of somebody else", "Ana", "Berta", false],
      ["that only starts alike", "Ana", "Anabel", false],
    ])("looks at the name: %s", async (_, first, second, same) => {
      const { user, name, press, close, reopen } = setup("lost");
      await user.type(name(), first);
      await press();
      await screen.findByText(LOST);
      await close();
      await reopen(second);
      await press();
      await screen.findByText(done);
      await settle();
      expect(messages(TWIN_SAVED)).toHaveLength(same ? 1 : 0);
      expect(messages(CLOSED)).toHaveLength(same ? 0 : 1);
    });

    it("looks at the size when a name is missing, and at the contact whatever the name", async () => {
      const { user, press, close, reopen } = setup("lost", "saved", "saved");
      const more = async (size: string, contact: string, guest: string) => {
        await user.clear(screen.getByLabelText("Party size"));
        await user.type(screen.getByLabelText("Party size"), size);
        await user.type(screen.getByLabelText("Contact"), contact);
        if (guest) await user.type(screen.getByLabelText("Guest name"), guest);
      };
      await more("2", "ana@example.com", "");
      await press();
      await screen.findByText(LOST);
      await close();
      await reopen();
      await more("4", "luis@example.com", "Luis");
      await press();
      await screen.findByText(done);
      await settle();
      expect(messages(CLOSED)).toHaveLength(1);
      await reopen();
      await more("4", "Ana@example.com", "Ana");
      await press();
      await screen.findByText(TWIN_SAVED);
    });

    it("takes the button from both while neither is confirmed, and gives it back when one is refused", async () => {
      const second = held({ status: 409, code: "guest_booking_limit" });
      const { press, close, reopen, keys } = setup("lost", second.answer);
      await press();
      await screen.findByText(LOST);
      await close();
      await screen.findByText(CLOSED);
      await reopen();
      await press();
      await waitFor(() => expect(keys()).toHaveLength(2));
      await screen.findByText(TWIN_SENT);
      expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
      await close();
      await waitFor(() => expect(messages(TWIN_SENT)).toHaveLength(2));
      await second.release();
      await screen.findByText(CLOSED);
      await settle();
      expect(messages(TWIN_SENT)).toEqual([]);
      expect(screen.getByRole("button", { name: "Send again" })).toBeInTheDocument();
    });

    it("offers no button for two in doubt that may be the same", async () => {
      const { press, close, reopen } = setup("lost", "lost");
      await press();
      await screen.findByText(LOST);
      await close();
      await reopen();
      await press();
      await waitFor(() => expect(messages(TWIN_SENT)).toHaveLength(2));
      await close();
      await settle();
      expect(messages(TWIN_SENT)).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
    });

    it("does not say it was saved only once when a late answer finds another one", async () => {
      const first = held("saved");
      const { press, close, reopen, booked } = setup(first.answer);
      await press();
      await close();
      await screen.findByText(CLOSED);
      await reopen();
      await press();
      await screen.findByText(done);
      await screen.findByText(TWIN_SAVED);
      await first.release();
      const message = await screen.findByText(/^It was saved: /);
      expect(message).toHaveTextContent("if there is one too many, cancel it.");
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
      expect(screen.queryByText(/^Confirmed/)).not.toBeInTheDocument();
      expect(booked.size).toBe(2);
    });

    it("does not call in doubt the one just sent when a late answer finds it on its way", async () => {
      const [first, second] = [held("saved"), held("saved")];
      const { press, close, reopen } = setup(first.answer, second.answer);
      await press();
      await close();
      await reopen();
      await press();
      await first.release();
      await screen.findByText(/^It was saved: /);
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
      await second.release();
      await screen.findByText(done);
    });

    it("waits for the answer of the one being sent again before it says anything of another", async () => {
      const second = held("saved");
      const { press, close, reopen, again } = setup("lost", second.answer);
      await press();
      await screen.findByText(LOST);
      await close();
      await screen.findByText(CLOSED);
      await again();
      await reopen();
      await press();
      await screen.findByText(done);
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
      await second.release();
      expect(await screen.findByText(/^It was saved: /)).toHaveTextContent("if there is one too many, cancel it.");
    });

    it("tells the second one in doubt that the first was saved after all", async () => {
      const first = held("saved");
      const { press, close, reopen } = setup(first.answer, "lost");
      await press();
      await close();
      await reopen();
      await press();
      await waitFor(() => expect(messages(TWIN_SENT)).toHaveLength(2));
      await first.release();
      await screen.findByText(TWIN_SAVED);
      await settle();
      expect(messages(/again without changing anything/)).toEqual([]);
      expect(messages(TWIN_SENT)).toEqual([]);
    });

    it("does not just ask to make again a cancelled one that has another", async () => {
      const { press, close, reopen, booked, keys } = setup("lost", "lost");
      await press();
      await screen.findByText(LOST);
      await close();
      await reopen();
      await press();
      await waitFor(() => expect(messages(TWIN_SENT)).toHaveLength(2));
      booked.get(keys()[1])!.status = "cancelled";
      await press();
      expect(await screen.findByText(/someone cancelled it/)).toHaveTextContent("Look in the agenda before you make it again.");
      expect(screen.queryByText(/If you still want it/)).not.toBeInTheDocument();
      // The first one is alone again, so sending it cannot make a second.
      expect(await screen.findByText(CLOSED)).toBeInTheDocument();
      expect(messages(TWIN_SAVED)).toEqual([]);
    });

    it("comes back once after a person took it away, when another that may be the same is saved", async () => {
      const second = held("saved");
      const { press, close, reopen } = setup("lost", second.answer);
      await press();
      await screen.findByText(LOST);
      await close();
      await screen.findByText(CLOSED);
      await settle();
      takeAway(CLOSED);
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
      await reopen();
      await press();
      await settle();
      // Only sent: nothing new to say yet.
      expect(messages(ANY_DOUBT)).toEqual([]);
      await second.release();
      expect(await screen.findByText(TWIN_SAVED)).toHaveTextContent("if there is one too many, cancel it.");
      await settle();
      takeAway(TWIN_SAVED);
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
      await reopen();
      await press();
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
    });

    it("comes back too when the other one is saved while the message is still leaving", async () => {
      const second = held("saved");
      const { press, close, reopen } = setup("lost", second.answer);
      await press();
      await screen.findByText(LOST);
      await close();
      await screen.findByText(CLOSED);
      await reopen();
      await press();
      await screen.findByText(TWIN_SENT);
      await settle();
      takeAway(TWIN_SENT);
      await waitFor(() => expect(messages(ANY_DOUBT)).toEqual([]));
      await second.release();
      await settle();
      expect(messages(TWIN_SAVED)).toHaveLength(1);
    });

    it("leaves alone the dialog of the next guest when the first is answered late", async () => {
      const first = held("saved");
      const { user, name, press, close, reopen, booked, keys } = setup(first.answer);
      await user.type(name(), "Ana");
      await press();
      await close();
      expect(await screen.findByText(CLOSED)).toHaveTextContent("Ana");
      await reopen("Berta");
      await first.release();

      expect(await screen.findByText(/^Confirmed/)).toBeInTheDocument();
      expect(messages(/^Confirmed/)[0]).toHaveTextContent(`Ana · ${details}`);
      await settle();
      expect(name()).toHaveValue("Berta");
      await press();
      await screen.findByText(done);
      expect(booked.size).toBe(2);
      expect(keys()[1]).not.toBe(keys()[0]);
    });

    it("does not free the next guest's dialog while its own booking is being sent", async () => {
      const first = held("saved");
      const second = held("saved");
      const { press, close, reopen } = setup(first.answer, second.answer);
      await press();
      await close();
      await reopen("Berta");
      await press();
      await first.release();
      await settle();
      expect(screen.getByRole("button", { name: busy })).toBeDisabled();
      await second.release();
    });

    it("names the booking that a late refusal is about, and does not show it in the next one", async () => {
      const first = held({ status: 409, code: "slot_taken" });
      const { user, name, press, close, reopen } = setup(first.answer);
      await user.type(name(), "Ana");
      await press();
      await close();
      await reopen("Berta");
      await first.release();
      expect(await screen.findByText(new RegExp(`It was not saved: Ana · ${details}\\. .+`))).toBeInTheDocument();
      expect(within(screen.getByRole("dialog")).queryByRole("alert")).not.toBeInTheDocument();
      await settle();
      expect(messages(ANY_DOUBT)).toEqual([]);
    });

    it("keeps the doubt when the screen that sent it goes away", async () => {
      const { press, unmount } = setup("lost");
      await press();
      await screen.findByText(LOST);
      const shown = vi.spyOn(toast, "error");
      unmount();
      expect(shown).toHaveBeenCalledWith(expect.stringMatching(CLOSED), expect.objectContaining({ action: expect.anything() }));
      shown.mockRestore();
    });
  });

  it("says that it is taking long, without giving up on it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true, now: Date.now() });
    const first = held("saved");
    const { press, api } = setup(first.answer);
    await press();
    await act(async () => vi.advanceTimersByTime(SLOW_MS - 1500));
    expect(messages(ANY_DOUBT)).toEqual([]);
    await act(async () => vi.advanceTimersByTime(1500));
    expect(await screen.findByText(SLOW)).toHaveTextContent(details);
    expect(screen.getByRole("button", { name: busy })).toBeDisabled();
    // What is being sent cannot be changed: its answer would close the dialog over the change.
    expect(screen.getByLabelText("Guest name")).toBeDisabled();
    expect(api.calls("POST", path)).toHaveLength(1);
    await first.release();
    expect(await screen.findByText(/^Confirmed/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(SLOW)).not.toBeInTheDocument());
  });

  it.each([
    ["transient", 500],
    ["error", 502],
    ["unknown_outcome", 503],
    ["idempotency_in_flight", 409],
  ])("does not say it failed on a %s answer, which may come after the booking was saved", async (code, status) => {
    const { press } = setup({ status, code });
    await press();
    expect(await screen.findByText(LOST)).toBeInTheDocument();
    expect(messages(/./)).toHaveLength(1);
  });

  it.each([
    ["venue_busy", 503, /so this one was not/],
    ["guest_booking_limit", 409, /./],
    ["never_heard_of_it", 409, new RegExp(failed)],
  ])("gives the reason of a refusal that did arrive: %s", async (code, status, text) => {
    const { press } = setup({ status, code });
    await press();
    await waitFor(() => expect(document.querySelector("[data-sonner-toast]")).toHaveTextContent(text));
    expect(messages(ANY_DOUBT)).toEqual([]);
  });

  it.each([
    [409, "guest_booking_limit"],
    [400, "outside_hours"],
  ])("takes the warning away when the same booking is refused with a %s, because then it was not saved", async (status, code) => {
    const { press, keys } = setup({ status: 502, code: "error" }, { status, code });
    await press();
    await screen.findByText(LOST);
    await press();
    await waitFor(() => expect(keys()).toHaveLength(2));
    await waitFor(() => expect(messages(ANY_DOUBT)).toEqual([]));
    expect(messages(/./)).toHaveLength(1);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it.each([
    [401, "unauthorized", 2],
    [403, "forbidden", 2],
    [429, "rate_limited", 2],
    // Its text says "this one was not saved", which would read as if it were about the booking.
    [503, "venue_busy", 1],
  ])("stays in doubt, and says why, when the second press is turned away with a %s", async (status, code, shown) => {
    const { press, keys, booked } = setup("lost", { status, code });
    await press();
    await screen.findByText(LOST);
    await press();
    await waitFor(() => expect(keys()).toHaveLength(2));
    await settle();
    expect(messages(LOST)).toHaveLength(1);
    expect(messages(/./)).toHaveLength(shown);
    expect(screen.queryByText(failed)).not.toBeInTheDocument();
    expect(screen.queryByText(/so this one was not/)).not.toBeInTheDocument();
    await press();
    await screen.findByText(/^Confirmed/);
    expect(new Set(keys()).size).toBe(1);
    expect(booked.size).toBe(1);
  });

  it("does not call done a booking that somebody cancelled in between, and books on the next press", async () => {
    const { press, keys, booked } = setup("lost");
    await press();
    await screen.findByText(LOST);
    booked.get(keys()[0])!.status = "cancelled";
    await press();
    expect(await screen.findByText(/saved and then someone cancelled it/)).toHaveTextContent(details);
    expect(screen.queryByText(/^Confirmed/)).not.toBeInTheDocument();
    await press();
    await screen.findByText(done);
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it.each([
    ["at the left on a tablet, clear of the buttons", "tablet", "left"],
    ["in the corner of every other message on a phone, so that a later refusal shows over it", "phone", "right"],
  ] as const)("puts the warning %s", async (_, device, side) => {
    screenIs(device);
    const { press } = setup("lost");
    await press();
    const message = (await screen.findByText(LOST)).closest("[data-sonner-toast]");
    expect(message).toHaveAttribute("data-x-position", side);
  });
});

describe("NewReservationDialog, when the lost booking shows up behind it", () => {
  afterEach(reset);
  const path = "/v1/venues/v1/reservations";
  const saved = {
    id: "r1", venueId: "v1", date: "2026-11-20", time: "20:30", service: "dinner", partySize: 2, status: "booked",
    version: 1, bookedVia: "staff", guest: { name: "Jane Doe" }, tables: ["t1"],
  };

  it("keeps the chosen table, now taken by that booking, so the next press repeats it", async () => {
    const { agenda, keys, api } = engine(path, ["lost"]);
    const user = userEvent.setup();
    renderWithApp(
      <NewReservationDialog
        venueId="v1" dayChangeTime="05:00" night="2026-11-20" date="2026-11-20" time="20:30" partySize={2} open
        onOpenChange={() => {}}
      />,
    );
    await user.click(await screen.findByRole("radio", { name: "Choose table" }));
    await user.click(screen.getByRole("button", { name: "Table 1 · 2" }));
    agenda.push(saved);
    await user.click(screen.getByRole("button", { name: "Create reservation" }));

    const table = (await screen.findByText("Busy · Jane Doe")).closest("button")!;
    expect(table).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
    expect(api.calls("POST", path)[1].body).toEqual(api.calls("POST", path)[0].body);
    // It can still be taken off, to book another table.
    await user.click(table);
    expect(table).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the time it sent when the first free one, its default, moves on", async () => {
    const { keys, api } = engine(path, ["lost"]);
    const user = userEvent.setup();
    function Screen() {
      const [time, setTime] = useState("20:30");
      return (
        <>
          <NewReservationDialog
            venueId="v1" dayChangeTime="05:00" night="2026-11-20" time={time} partySize={2} open timeEditable
            onOpenChange={() => {}}
          />
          <span data-testid="later" onClick={() => setTime("21:00")} />
        </>
      );
    }
    renderWithApp(<Screen />);
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    await waitFor(() => expect(keys()).toHaveLength(1));
    fireEvent.click(screen.getByTestId("later"));
    expect(within(screen.getByRole("dialog")).getByLabelText("Time")).toHaveValue("20:30");
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
    expect(api.calls("POST", path)[1].body).toMatchObject({ time: "20:30" });
  });

  it("lets go of a chosen table that somebody else took, as before", async () => {
    const { agenda } = engine(path, [{ status: 409, code: "slot_taken" }]);
    const user = userEvent.setup();
    renderWithApp(
      <NewReservationDialog
        venueId="v1" dayChangeTime="05:00" night="2026-11-20" date="2026-11-20" time="20:30" partySize={2} open
        onOpenChange={() => {}}
      />,
    );
    await user.click(await screen.findByRole("radio", { name: "Choose table" }));
    await user.click(screen.getByRole("button", { name: "Table 1 · 2" }));
    agenda.push(saved);
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    const table = (await screen.findByText("Busy · Jane Doe")).closest("button")!;
    await waitFor(() => expect(table).toHaveAttribute("aria-pressed", "false"));
    expect(table).toHaveAttribute("aria-disabled", "true");
  });

  it("lets go of a taken table in the next opening too", async () => {
    const { agenda } = engine(path, ["lost"]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    function Screen() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <NewReservationDialog
            venueId="v1" dayChangeTime="05:00" night="2026-11-20" date="2026-11-20" time="20:30" partySize={2}
            open={open} onOpenChange={setOpen}
          />
        </>
      );
    }
    const { queryClient } = renderWithApp(<Screen />);
    await screen.findByRole("radio", { name: "Choose table" });
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    await screen.findByText(LOST);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(await screen.findByRole("radio", { name: "Choose table" }));
    await user.click(screen.getByRole("button", { name: "Table 1 · 2" }));
    agenda.push(saved);
    await act(() => queryClient.invalidateQueries({ queryKey: ["agenda", "v1"] }));
    const table = (await screen.findByText("Busy · Jane Doe")).closest("button")!;
    await waitFor(() => expect(table).toHaveAttribute("aria-pressed", "false"));
  });
});

describe("two bookings without a name", () => {
  afterEach(() => {
    vi.useRealTimers();
    reset();
  });

  it("tells two walk-ins apart by the time at the venue, and by the table of the saved one", async () => {
    vi.setSystemTime(new Date("2026-11-20T08:40:00Z"));
    const path = "/v1/venues/v1/reservations/walk-in";
    let sent = 0;
    mockApi({
      "GET /v1/venues/v1/tables": { body: { tables: TABLES } },
      [`POST ${path}`]: () => {
        if (++sent === 1) throw new TypeError("Failed to fetch");
        return { body: { id: "r2", status: "seated", time: "21:55", tables: ["t2"] } };
      },
    });
    function Screen() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <WalkInDialog venueId="v1" open={open} onOpenChange={setOpen} tableId="t1" tableName="Table 1" />
        </>
      );
    }
    const { queryClient } = renderWithApp(<Screen />);
    queryClient.setQueryData(["venues"], { venues: [{ id: "v1", timezone: "Pacific/Auckland" }] });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const click = (name: string) => user.click(screen.getByRole("button", { name }));
    await click("Seat guest");
    await screen.findByText(LOST);
    await click("Cancel");
    vi.setSystemTime(new Date("2026-11-20T08:54:00Z"));
    await click("Open");
    await click("Seat guest");
    expect(await screen.findByText(TWIN_SAVED)).toHaveTextContent(
      "saved: 2 guests · 21:40 · Tables: Table 1. Another one that may be the same is already saved: 2 guests · 21:55 · Tables: Table 2.",
    );
  });

  it("names the table chosen for a new reservation before it is saved", async () => {
    engine("/v1/venues/v1/reservations", ["lost"]);
    renderWithApp(
      <NewReservationDialog
        venueId="v1" dayChangeTime="05:00" night="2026-11-20" date="2026-11-20" time="20:30" partySize={2} open
        onOpenChange={() => {}}
      />,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "Choose table" }));
    await user.click(screen.getByRole("button", { name: "Table 1 · 2" }));
    await user.click(screen.getByRole("button", { name: "Create reservation" }));
    expect(await screen.findByText(LOST)).toHaveTextContent("2 guests · Friday, November 20 at 20:30 · Tables: Table 1.");
  });
});

describe("when the list of tables did not load", () => {
  afterEach(reset);

  it.each(DIALOGS)("$what: the message names no table, not its internal id", async ({ path, button, done, Dialog }) => {
    let sent = 0;
    mockApi({
      "GET /v1/venues/v1/tables": { status: 500, body: { code: "transient" } },
      "GET /v1/venues/v1/agenda": { body: { reservations: [] } },
      [`POST ${path}`]: () => {
        if (++sent === 1) throw new TypeError("Failed to fetch");
        return { body: { id: "r1", status: "booked", time: "21:40", tables: ["t1"] } };
      },
    });
    renderWithApp(<Dialog open onOpenChange={() => {}} />);
    const user = userEvent.setup();
    const press = () => user.click(screen.getByRole("button", { name: button }));
    await press();
    await screen.findByText(LOST);
    await press();
    const confirmed = (await screen.findByText(/^Confirmed/)).closest("[data-sonner-toast]")!;
    expect(confirmed).toHaveTextContent("2 guests");
    expect(confirmed.textContent).not.toMatch(/Table|t1|Unassigned/i);
    // The same without a doubt first.
    await press();
    const saved = (await screen.findByText(done)).closest("[data-sonner-toast]")!;
    expect(saved.textContent).not.toMatch(/Table|t1|Unassigned/i);
  });
});

describe("a lost answer, in Spanish", () => {
  beforeEach(() => useUiStore.setState({ locale: "es" }));
  afterEach(() => {
    reset();
    useUiStore.setState({ locale: "en" });
  });

  it.each([
    [0, "Crear reserva", "2 comensales · viernes, 20 de noviembre a las 20:30"],
    [1, "Sentar cliente", "2 comensales · 21:40"],
  ])("says what to do with the dialog open, and what once it is closed", async (index, button, what) => {
    const { Dialog, path } = DIALOGS[index];
    vi.setSystemTime(new Date(2026, 10, 20, 21, 40));
    engine(path, ["lost"]);
    function Screen() {
      const [open, setOpen] = useState(true);
      return <Dialog open={open} onOpenChange={setOpen} />;
    }
    renderWithApp(<Screen />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole("button", { name: button }));
    expect(
      await screen.findByText(
        `No sabemos si se ha guardado: ${what}. Vuelve a pulsar «${button}» sin cambiar nada: es el mismo envío, no otro. Si cierras para mirar la agenda, podrás enviarlo otra vez desde este aviso.`,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(
      await screen.findByText(
        `No sabemos si se ha guardado: ${what}. Mira la agenda: si ya está, quita este aviso. Si no está, pulsa «Enviar otra vez».`,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enviar otra vez" }));
    expect(await screen.findByText("Confirmado: se ha guardado.")).toBeInTheDocument();
  });
});
