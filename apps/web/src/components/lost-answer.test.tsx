import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentType, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import "@/components/ui/sonner";
import { WalkInDialog } from "@/components/reservation/walk-in-dialog";
import { CreateKeyDialog } from "@/components/setup/create-key-dialog";
import { FloorEditor } from "@/components/setup/floor-editor";
import { OnlineBookingCard } from "@/components/setup/online-booking-card";
import { InviteDialog } from "@/components/team/invite-dialog";
import { CreateVenueDialog } from "@/components/venue/create-venue-dialog";
import { AddWaitlistDialog } from "@/components/waitlist/add-waitlist-dialog";
import { WaitlistView } from "@/components/waitlist/waitlist-view";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";

/** Loses the first answer of a route, then answers. */
function loseFirst(body: unknown) {
  let lost = false;
  return (): MockResponse => {
    if (lost) return { status: 201, body };
    lost = true;
    throw new TypeError("Failed to fetch");
  };
}

interface DialogProps {
  venueId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** A dialog that closes and opens as it does in the app. */
function openDialog(Dialog: ComponentType<DialogProps>) {
  function Screen() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <Dialog venueId="v1" open={open} onOpenChange={setOpen} />
      </>
    );
  }
  const { queryClient } = renderWithApp(<Screen />);
  // Radix turns pointer events off on <body>; the stylesheet that turns them back on for messages is not loaded here.
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  return { user, queryClient, click: (name: string) => user.click(screen.getByRole("button", { name })) };
}

/** Holds the answer of every write until the returned function is called. */
function holdAnswers() {
  let answer = () => {};
  const until = new Promise<void>((resolve) => (answer = resolve));
  const answered = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    const response = await answered(...args);
    if (args[1]?.method === "POST") await until;
    return response;
  };
  return () => answer();
}

/** The messages on the screen, without those on their way out. */
const messages = () =>
  [...document.querySelectorAll("[data-sonner-toast][data-removed=false]")].map((m) => m.textContent);

const COULD_NOT_CONFIRM = "We could not confirm that this was saved. Check and try again.";

describe("writes that would repeat after a lost answer", () => {
  afterEach(() => {
    cleanup();
    resetApiMocks();
  });

  it("adds to the waitlist once, under one key", async () => {
    const path = "/v1/venues/v1/waitlist";
    const api = mockApi({ [`POST ${path}`]: loseFirst({ entries: [] }) });
    const { click, queryClient } = openDialog(AddWaitlistDialog);
    queryClient.setQueryData(["waitlist", "v1"], { entries: [] });
    await click("Add to waitlist");
    await screen.findByText(/We do not know if it was saved: 2 guests · \d\d:\d\d\. Press “Add to waitlist” again.*look in the waitlist/);
    expect(messages()).toHaveLength(1);
    expect(queryClient.getQueryState(["waitlist", "v1"])?.isInvalidated).toBe(true);
    await click("Add to waitlist");
    expect(await screen.findByText("Confirmed: it was saved.")).toBeInTheDocument();
    expect(screen.queryByText("Added to the waitlist")).not.toBeInTheDocument();
    const keys = api.calls("POST", path).map((r) => r.headers["Idempotency-Key"]);
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it("sends the guest in doubt to the waitlist from the message, and leaves alone the next one", async () => {
    const path = "/v1/venues/v1/waitlist";
    const api = mockApi({ [`POST ${path}`]: loseFirst({ entries: [] }) });
    const { user, click } = openDialog(AddWaitlistDialog);
    await user.type(screen.getByLabelText("Guest name"), "Ana");
    await click("Add to waitlist");
    await screen.findByText(/We do not know if it was saved: Ana · 2 guests/);
    await click("Cancel");
    await screen.findByText(/Look in the waitlist: .*press “Send again”/);
    await click("Open");
    await user.type(screen.getByLabelText("Guest name"), "Berta");
    await click("Send again");
    await screen.findByText("Confirmed: it was saved.");
    expect(screen.getByLabelText("Guest name")).toHaveValue("Berta");
    const calls = api.calls("POST", path);
    expect(calls[1].headers["Idempotency-Key"]).toBe(calls[0].headers["Idempotency-Key"]);
    expect(calls[1].body).toEqual(calls[0].body);
  });

  it.each([
    ["keeps", "Berta", 1],
    ["takes away", "Ana", 0],
  ])("%s the button of a waitlist entry in doubt when %s is added after it", async (_, next, buttons) => {
    mockApi({ "POST /v1/venues/v1/waitlist": loseFirst({ entries: [] }) });
    const { user, click } = openDialog(AddWaitlistDialog);
    await user.type(screen.getByLabelText("Guest name"), "Ana");
    await click("Add to waitlist");
    await screen.findByText(/We do not know if it was saved: Ana/);
    await click("Cancel");
    await screen.findByRole("button", { name: "Send again" });
    await click("Open");
    await user.type(screen.getByLabelText("Guest name"), next);
    await click("Add to waitlist");
    await screen.findByText("Added to the waitlist");
    expect(screen.queryAllByRole("button", { name: "Send again" })).toHaveLength(buttons);
  });

  it("does not let the waitlist details change while they are being sent", async () => {
    mockApi({ "POST /v1/venues/v1/waitlist": { status: 201, body: { entries: [] } } });
    const answer = holdAnswers();
    const { click } = openDialog(AddWaitlistDialog);
    await click("Add to waitlist");
    expect(screen.getByLabelText("Guest name")).toBeDisabled();
    await act(async () => answer());
    await screen.findByText("Added to the waitlist");
  });

  describe("another booking of the same party, made somewhere else", () => {
    /** A walk-in for Ana whose answer got lost, its dialog closed, beside another screen that can book. */
    async function walkInLost(rest: (venueId: string) => ReactElement, routes: Parameters<typeof mockApi>[0]) {
      mockApi({ "POST /v1/venues/v1/reservations/walk-in": loseFirst({ id: "r1", status: "seated", tables: [] }), ...routes });
      function Screen() {
        const [open, setOpen] = useState(true);
        const [venueId, setVenueId] = useState("v1");
        return (
          <>
            <button onClick={() => setVenueId("v2")}>Other venue</button>
            <WalkInDialog venueId="v1" open={open} onOpenChange={setOpen} />
            {!open && rest(venueId)}
          </>
        );
      }
      renderWithApp(<Screen />);
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const click = (name: string) => user.click(screen.getByRole("button", { name }));
      await user.type(screen.getByLabelText("Guest name"), "Ana");
      await click("Seat guest");
      await screen.findByText(/We do not know if it was saved: Ana/);
      await click("Cancel");
      await screen.findByRole("button", { name: "Send again" });
      return { user, click };
    }

    /** Seats `guestName` from the waitlist with a walk-in for Ana in doubt. */
    async function seatFromWaitlist(guestName: string) {
      const entry = { id: "w1", venueId: "v1", partySize: 3, zone: "", guestName, guestContact: "", status: "waiting", reservationId: null, createdAt: new Date().toISOString() };
      const { user } = await walkInLost((venueId) => <WaitlistView venueId={venueId} />, {
        "GET /v1/venues/v1/waitlist": { body: { entries: [entry] } },
        "GET /v1/venues/v1/tables": { body: { tables: [{ id: "t2", name: "Terrace 2" }] } },
        "POST /v1/venues/v1/waitlist/w1/seat": { body: { id: "r2", venueId: "v1", time: "21:45", tables: ["t2"] } },
      });
      await user.click(await screen.findByRole("button", { name: "Seat" }));
    }

    it("keeps the button when the waitlist seats another party", async () => {
      await seatFromWaitlist("Berta");
      await screen.findByText("Guest seated");
      expect(screen.getByRole("button", { name: "Send again" })).toBeInTheDocument();
    });

    it("takes the button away when the waitlist seats it", async () => {
      await seatFromWaitlist("Ana");
      expect(await screen.findByText(/Another one that may be the same is already saved: Ana · 3 guests · 21:45 · Tables: Terrace 2\. Look in the agenda/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
    });

    it("does not mistake for it an entry of the waitlist", async () => {
      const { user, click } = await walkInLost((venueId) => <AddWaitlistDialog venueId={venueId} open onOpenChange={() => {}} />, {
        "POST /v1/venues/v1/waitlist": { status: 201, body: { entries: [] } },
      });
      await user.type(screen.getByLabelText("Guest name"), "Ana");
      await click("Add to waitlist");
      await screen.findByText("Added to the waitlist");
      expect(screen.getByRole("button", { name: "Send again" })).toBeInTheDocument();
    });

    it("does not mistake for it a booking of another venue", async () => {
      const { user, click } = await walkInLost((venueId) => (venueId === "v2" ? <WalkInDialog venueId="v2" open onOpenChange={() => {}} /> : <></>), {
        "POST /v1/venues/v2/reservations/walk-in": { status: 201, body: { id: "r2", status: "seated", tables: [] } },
      });
      await click("Other venue");
      await user.type(await screen.findByLabelText("Guest name"), "Ana");
      await click("Seat guest");
      await screen.findByText("Guest seated");
      expect(screen.getByRole("button", { name: "Send again" })).toBeInTheDocument();
    });
  });

  it("registers one API key, and shows the one that was registered", async () => {
    const path = "/v1/venues/v1/keys";
    const api = mockApi({ [`POST ${path}`]: loseFirst({ keys: [] }) });
    const { user, click, queryClient } = openDialog(CreateKeyDialog);
    queryClient.setQueryData(["keys", "v1"], { keys: [] });
    await user.type(screen.getByLabelText("Principal"), "claude");
    await click("Create key");
    await screen.findByText(/We do not know if the key “claude” was created\. Press the button again/);
    expect(messages()).toHaveLength(1);
    expect(queryClient.getQueryState(["keys", "v1"])?.isInvalidated).toBe(true);
    const { key } = api.calls("POST", path)[0].body as { key: string };
    expect(document.body.innerHTML).not.toContain(key);
    await click("Create key");
    expect(await screen.findByText(key)).toBeInTheDocument();
    // The dialog shows the key, which says it all.
    expect(screen.queryByText(/^Confirmed/)).not.toBeInTheDocument();
    expect(api.calls("POST", path)[1].body).toEqual(api.calls("POST", path)[0].body);
  });

  it("does not offer to send an API key again without the dialog that shows it", async () => {
    mockApi({ "POST /v1/venues/v1/keys": loseFirst({ keys: [] }) });
    const { user, click } = openDialog(CreateKeyDialog);
    await user.type(screen.getByLabelText("Principal"), "claude");
    await click("Create key");
    await screen.findByText(/Press the button again/);
    await click("Cancel");
    expect(await screen.findByText(/it can no longer be shown\. Look in the list/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
  });

  it("does not show the API key of a closed dialog in the next one", async () => {
    const api = mockApi({ "POST /v1/venues/v1/keys": { status: 201, body: { keys: [] } } });
    const answer = holdAnswers();
    const { user, click } = openDialog(CreateKeyDialog);
    await user.type(screen.getByLabelText("Principal"), "claude");
    await click("Create key");
    await click("Cancel");
    await click("Open");
    await act(async () => answer());
    expect(await screen.findByText(/The key “claude” was created after you closed/)).toBeInTheDocument();
    const { key } = api.calls("POST", "/v1/venues/v1/keys")[0].body as { key: string };
    expect(document.body.innerHTML).not.toContain(key);
    expect(screen.getByLabelText("Principal")).toHaveValue("");
  });

  it("does not say a floor object failed when it may be there, and reads the plan again", async () => {
    const path = "/v1/venues/v1/floor-items";
    const api = mockApi({
      "GET /v1/venues/v1/tables": { body: { tables: [] } },
      [`GET ${path}`]: { body: { items: [] } },
      [`POST ${path}`]: loseFirst({ items: [] }),
    });
    renderWithApp(<FloorEditor venueId="v1" />);
    await waitFor(() => expect(api.calls("GET", path)).toHaveLength(1));
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Add element" }));
    await user.click(await screen.findByRole("option", { name: "Bar" }));
    expect(await screen.findByText(COULD_NOT_CONFIRM)).toBeInTheDocument();
    await waitFor(() => expect(api.calls("GET", path)).toHaveLength(2));
  });

  it("does not say the booking key is the old one when it may have changed, and reads it again", async () => {
    const path = "/v1/venues/v1/online-booking";
    const settings = (bookingKey: string) => ({ body: { enabled: true, bookingKey, turnstile: null, minNoticeMinutes: 60, allowedOrigins: [], theme: {} } });
    let key = "pk_old";
    mockApi({
      [`GET ${path}`]: () => settings(key),
      [`POST ${path}/rotate-key`]: () => {
        key = "pk_new";
        throw new TypeError("Failed to fetch");
      },
    });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    const user = userEvent.setup();
    expect(await screen.findByLabelText("Public booking key")).toHaveValue("pk_old");
    await user.click(screen.getByRole("button", { name: "Rotate key" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Rotate key" }));
    expect(await screen.findByText(COULD_NOT_CONFIRM)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Public booking key")).toHaveValue("pk_new"));
  });

  it("does not say a new venue failed when it may exist, and reads the venues again", async () => {
    mockApi({ "POST /v1/venues": loseFirst({}) });
    const { queryClient } = renderWithApp(<CreateVenueDialog triggerLabel="New" />);
    queryClient.setQueryData(["venues"], { venues: [] });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New" }));
    await user.type(screen.getByLabelText("Name"), "Casa Nueva{Enter}");
    expect(await screen.findByText(COULD_NOT_CONFIRM)).toBeInTheDocument();
    expect(queryClient.getQueryState(["venues"])?.isInvalidated).toBe(true);
  });

  it("does not say an invitation failed when it may exist, and reads the list again", async () => {
    const path = "/v1/venues/v1/invitations";
    mockApi({ [`POST ${path}`]: loseFirst({}) });
    const { queryClient } = renderWithApp(<InviteDialog venueId="v1" open onOpenChange={() => {}} />);
    queryClient.setQueryData(["invitations", "v1"], { invitations: [] });
    await userEvent.setup().click(screen.getByRole("button", { name: "Create invitation" }));
    expect(await screen.findByText(COULD_NOT_CONFIRM)).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryState(["invitations", "v1"])?.isInvalidated).toBe(true));
  });
});
