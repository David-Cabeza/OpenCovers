import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/components/ui/sonner";
import { AddWaitlistDialog } from "@/components/waitlist/add-waitlist-dialog";
import { faded, fading } from "@/test/fading";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";
import { NewReservationDialog } from "./new-reservation-dialog";
import { WalkInDialog } from "./walk-in-dialog";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const DIALOGS = [
  {
    what: "a reservation",
    path: "/v1/venues/v1/reservations",
    button: "Create reservation",
    busy: "Creating…",
    Dialog: (props: DialogProps) => (
      <NewReservationDialog venueId="v1" dayChangeTime="05:00" night="2026-11-20" date="2026-11-20" time="20:30" partySize={2} {...props} />
    ),
  },
  {
    what: "a walk-in",
    path: "/v1/venues/v1/reservations/walk-in",
    button: "Seat guest",
    busy: "Seating…",
    Dialog: (props: DialogProps) => <WalkInDialog venueId="v1" {...props} />,
  },
  {
    what: "a waitlist entry",
    path: "/v1/venues/v1/waitlist",
    button: "Add to waitlist",
    busy: "Adding…",
    Dialog: (props: DialogProps) => <AddWaitlistDialog venueId="v1" {...props} />,
  },
];

type Answer = "saved" | "lost" | "taken";

afterEach(() => {
  resetApiMocks();
  vi.restoreAllMocks();
});

describe.each(DIALOGS)("$what, when its button is pressed again", ({ path, button, busy, Dialog }) => {
  /** A server that keeps one for each key, as the real one does. With `slow`, no answer comes until `answer`. */
  async function setup({ answers = [], slow = false }: { answers?: Answer[]; slow?: boolean } = {}) {
    fading();
    const kept = new Set<string>();
    const api = mockApi({
      [`POST ${path}`]: ({ headers }: RecordedRequest) => {
        const next = answers.shift() ?? "saved";
        if (next === "taken") return { status: 409, body: { code: "slot_taken" } };
        kept.add(headers["Idempotency-Key"]);
        if (next === "lost") throw new TypeError("Failed to fetch");
        return { status: 201, body: { id: `r${kept.size}`, status: "booked", tables: [], entries: [] } };
      },
    });
    const reach = globalThis.fetch;
    const waiting: (() => void)[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await reach(input, init);
      if (slow && init?.method === "POST") await new Promise<void>((resolve) => waiting.push(resolve));
      return res;
    });
    function Screen() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <Dialog open={open} onOpenChange={setOpen} />
        </>
      );
    }
    renderWithApp(<Screen />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const box = screen.getByRole("dialog");
    const submit = box.querySelector<HTMLButtonElement>("button[type=submit]")!;
    await waitFor(() => expect(submit).toBeEnabled());
    return {
      user,
      kept,
      submit,
      sends: () => api.calls("POST", path).length,
      tap: (target: HTMLElement = submit) => user.pointer({ keys: "[TouchA]", target }),
      cancel: () => user.pointer({ keys: "[TouchA]", target: screen.getByRole("button", { name: "Cancel" }) }),
      answer: async () => {
        await waitFor(() => expect(waiting).not.toHaveLength(0));
        await act(async () => waiting.splice(0).forEach((resolve) => resolve()));
      },
      leaving: () => waitFor(() => expect(box).toHaveAttribute("data-state", "closed")),
      // A click alone, as a keyboard sends: a whole press also counts as one outside the window that is leaving.
      reopen: () => act(() => screen.getByText("Open").click()),
    };
  }

  /** Long enough for a press to have been sent, and for its answer. */
  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

  const AGAIN: [string, (user: ReturnType<typeof userEvent.setup>, submit: HTMLElement) => Promise<unknown>][] = [
    ["a second tap", (user, submit) => user.pointer({ keys: "[TouchA]", target: submit })],
    ["four more taps", async (user, submit) => {
      for (let i = 0; i < 4; i++) await user.pointer({ keys: "[TouchA]", target: submit });
    }],
    ["the second click of a double one", (user, submit) => user.click(submit)],
    ["Enter", async (user, submit) => {
      act(() => submit.focus());
      await user.keyboard("{Enter}");
    }],
  ];

  it.each(AGAIN)("keeps one with %s while the window fades", async (_, again) => {
    const { user, kept, submit, sends, tap, leaving } = await setup();
    await tap();
    await leaving();
    await again(user, submit);
    await settled();
    await faded();
    expect(sends()).toBe(1);
    expect(kept.size).toBe(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps one on a slow network, with a tap while it is sent and another while the window fades", async () => {
    const { kept, submit, sends, tap, answer, leaving } = await setup({ slow: true });
    await tap();
    await waitFor(() => expect(submit).toHaveTextContent(busy));
    await tap();
    await answer();
    await leaving();
    await tap();
    await settled();
    expect(sends()).toBe(1);
    expect(kept.size).toBe(1);
  });

  it("keeps one when the finger goes down while it is sent and comes up while the window fades", async () => {
    const { user, kept, submit, sends, tap, answer, leaving } = await setup({ slow: true });
    await tap();
    await waitFor(() => expect(submit).toHaveTextContent(busy));
    await user.pointer({ keys: "[TouchA>]", target: submit });
    await answer();
    await leaving();
    await user.pointer({ keys: "[/TouchA]", target: submit });
    await settled();
    expect(sends()).toBe(1);
    expect(kept.size).toBe(1);
  });

  it("keeps one when the first answer is lost and it is sent again with two taps", async () => {
    const { kept, submit, sends, tap, leaving } = await setup({ answers: ["lost"] });
    await tap();
    await screen.findByText(/We do not know if it was saved/);
    await waitFor(() => expect(submit).toBeEnabled());
    await tap();
    await leaving();
    await tap();
    await settled();
    expect(sends()).toBe(2);
    expect(kept.size).toBe(1);
  });

  it("keeps one when the window is closed with it on its way, and its button is tapped while it fades", async () => {
    const { kept, sends, tap, cancel, answer, leaving } = await setup({ slow: true });
    await tap();
    await waitFor(() => expect(sends()).toBe(1));
    await cancel();
    await leaving();
    await tap();
    await settled();
    await answer();
    expect(sends()).toBe(1);
    expect(kept.size).toBe(1);
  });

  it("keeps none when the window is closed and its button is tapped while it fades", async () => {
    const { sends, tap, cancel, leaving } = await setup();
    await cancel();
    await leaving();
    await tap();
    await settled();
    expect(sends()).toBe(0);
  });

  it("still sends again after a refusal, as when somebody else took the table, and keeps one", async () => {
    const { kept, submit, sends, tap, leaving } = await setup({ answers: ["taken"] });
    await tap();
    await waitFor(() => expect(sends()).toBe(1));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(kept.size).toBe(0);
    await tap();
    await leaving();
    await tap();
    await settled();
    expect(sends()).toBe(2);
    expect(kept.size).toBe(1);
  });

  it.each([
    ["once the window is gone", faded],
    ["while it still fades", async () => {}],
  ])("keeps two that are the same when it is opened again on purpose, %s", async (_, first) => {
    const { kept, sends, tap, leaving, reopen } = await setup();
    await tap();
    await leaving();
    await first();
    reopen();
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveAttribute("data-state", "open"));
    await tap(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(kept.size).toBe(2));
    expect(sends()).toBe(2);
  });
});
