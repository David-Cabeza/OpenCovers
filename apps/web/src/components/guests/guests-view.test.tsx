import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import { queryClient } from "@/lib/query-client";
import { booking, GUESTS, guestServer } from "@/test/guest-server";
import { renderWithApp, resetApiMocks } from "@/test/mock-api";
import { GuestsView } from "./guests-view";

const open = () =>
  renderWithApp(
    <NavigationProvider value={{ goTo: vi.fn(), role: "admin" }}>
      <GuestsView venueId="v1" />
    </NavigationProvider>,
    queryClient.getDefaultOptions().queries,
  );

const list = () => screen.getByRole("region", { name: "Guest list" });
const record = () => screen.getByRole("region", { name: "Guest record" });
const rows = () => within(list()).queryAllByRole("button", { name: /Last activity/ });
const row = (name: RegExp) => within(list()).findByRole("button", { name });
const search = () => screen.getByRole("searchbox", { name: "Search guests" });
const history = () => within(record()).queryAllByRole("listitem");

afterEach(() => {
  resetApiMocks();
  focusManager.setFocused(undefined);
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  vi.useRealTimers();
});

describe("the guest list", () => {
  it("shows each guest with their contact and the venue's date of their last activity", async () => {
    guestServer();
    open();

    const eva = await row(/eva@example\.com/);
    expect(eva).toHaveTextContent("Eva Ruiz");
    expect(await within(eva).findByText("Last activity Nov 2, 2026")).toBeInTheDocument();
    expect(await row(/\+34600123456/)).toHaveTextContent("Eva Ruiz");
    expect(within(record()).getByText("Choose a guest to see their record")).toBeInTheDocument();
  });

  it("names a guest that no booking named", async () => {
    const server = guestServer();
    server.guest("g3").name = "";
    open();

    expect(await row(/No name.*jon@example\.com/)).toBeInTheDocument();
  });

  it("loads the next page with the cursor, and leaves the focus on the new rows after the last one", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    server.state.pageSize = 2;
    open();

    await user.click(await within(list()).findByRole("button", { name: "Load more" }));

    const jon = await row(/Jon Sanz/);
    expect(rows()).toHaveLength(3);
    expect(server.searches()).toEqual([{}, { cursor: "2" }]);
    expect(within(list()).queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    await waitFor(() => expect(jon).toHaveFocus());
  });

  it("says that the venue has no guests yet", async () => {
    const server = guestServer();
    server.state.guests.length = 0;
    open();

    expect(await screen.findByText("No guests yet")).toBeInTheDocument();
    expect(screen.queryByText("No guest matches this search")).not.toBeInTheDocument();
  });

  it("sends a name as a name and a contact as a contact, and goes back to everyone", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    open();
    await row(/Jon Sanz/);

    await user.type(search(), "jon{Enter}");
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.clear(search());
    await user.type(search(), "+34600123456");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await row(/\+34600123456/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear search" }));

    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(server.searches()).toEqual([{}, { name: "jon" }, { contact: "+34600123456" }, {}]);
    expect(search()).toHaveValue("");
    expect(search()).toHaveFocus();
    expect(search()).toHaveAccessibleDescription(/A name matches by how it begins.*has to be complete/);
  });

  it("does not search while the text is being typed", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    open();
    await row(/Jon Sanz/);

    await user.type(search(), "eva");

    expect(server.searches()).toEqual([{}]);
  });

  it("says that nothing matches a search, which is not the same as having no guests", async () => {
    const user = userEvent.setup();
    guestServer();
    open();
    await row(/Jon Sanz/);

    await user.type(search(), "zoe{Enter}");

    expect(await screen.findByText("No guest matches this search")).toBeInTheDocument();
    expect(screen.queryByText("No guests yet")).not.toBeInTheDocument();
  });

  it("offers to try again when the list cannot be loaded", async () => {
    const user = userEvent.setup();
    let failing = true;
    guestServer({
      routes: {
        [`GET ${GUESTS}`]: () =>
          failing ? { status: 500, body: { code: "transient" } } : { body: { guests: [], nextCursor: null } },
      },
    });
    renderWithApp(<GuestsView venueId="v1" />);

    expect(await screen.findByText("Could not load the guests")).toBeInTheDocument();
    expect(screen.queryByText("No guests yet")).not.toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("No guests yet")).toBeInTheDocument();
  });

  const paged = (second: () => { status?: number; body: unknown }) => {
    const first = {
      guests: [{ id: "g1", name: "Eva Ruiz", email: "eva@example.com", phone: null, lastVisitAt: "2026-11-01T10:00:00Z" }],
      nextCursor: "next",
    };
    return guestServer({
      routes: { [`GET ${GUESTS}`]: (req) => (req.path.includes("cursor=") ? second() : { body: first }) },
    });
  };

  it("keeps the rows when the next page fails, and asks for that page again", async () => {
    const user = userEvent.setup();
    let failing = true;
    paged(() =>
      failing ? { status: 500, body: { code: "transient" } } : { body: { guests: [], nextCursor: null } },
    );
    renderWithApp(<GuestsView venueId="v1" />);

    await user.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Could not load more guests.")).toBeInTheDocument();
    expect(rows()).toHaveLength(1);
    failing = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(screen.queryByText("Could not load more guests.")).not.toBeInTheDocument());
  });

  it("offers to start again from the first page when the cursor is refused", async () => {
    const user = userEvent.setup();
    const server = paged(() => ({ status: 400, body: { code: "invalid_request" } }));
    renderWithApp(<GuestsView venueId="v1" />);

    await user.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("The list cannot continue from here.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start again from the first page" }));

    await waitFor(() => expect(screen.queryByText("The list cannot continue from here.")).not.toBeInTheDocument());
    const first = await row(/Eva Ruiz/);
    await waitFor(() => expect(first).toHaveFocus());
    expect(server.searches()).toEqual([{}, { cursor: "next" }, {}]);
  });
});

describe("a guest's record", () => {
  it("shows who they are and their bookings, newest first, with the note and without allergies", async () => {
    const user = userEvent.setup();
    guestServer();
    open();

    await user.click(await row(/eva@example\.com/));

    expect(await within(record()).findByRole("heading", { name: "Eva Ruiz" })).toBeInTheDocument();
    expect(within(record()).getByText("eva@example.com")).toBeInTheDocument();
    const fact = (label: string) => within(record()).getByText(label).nextElementSibling;
    expect(fact("Bookings")).toHaveTextContent("2");
    expect(fact("First booking")).toHaveTextContent("Oct 1, 2026");
    expect(fact("Last activity")).toHaveTextContent("Nov 2, 2026");
    await waitFor(() => expect(history()[1]).toHaveTextContent("Oct 1, 2026"));
    await waitFor(() => expect(history()[0]).toHaveTextContent("Nov 5, 2026"));
    expect(history()[0]).toHaveTextContent("14:00Party of 4Booked");
    expect(history()[0]).toHaveTextContent("Window table");
    expect(history()[1]).toHaveTextContent("21:00Party of 2Attended");
    expect(document.body).not.toHaveTextContent(/peanut|vegan|onion|allerg/i);
  });

  it("reads ten bookings at a time", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 12 }, (_, i) => booking(`b${i}`, `2026-09-${String(i + 1).padStart(2, "0")}`, "21:00"));
    const server = guestServer({
      routes: {
        ...Object.fromEntries(many.map((b) => [`GET /v1/venues/v1/reservations/${b.id}`, { body: b }])),
        [`GET ${GUESTS}/g3`]: {
          body: {
            id: "g3",
            name: "Jon Sanz",
            email: "jon@example.com",
            phone: null,
            lastVisitAt: "2026-09-12T19:00:00Z",
            firstVisitAt: "2026-09-01T19:00:00Z",
            visitCount: 12,
            reservations: many.map(({ id, status }) => ({ id, status })),
            mergedGuests: [],
          },
        },
      },
    });
    const read = () => server.requests.filter((r) => r.path.includes("/reservations/")).map((r) => r.path.split("/").pop());
    open();

    await user.click(await row(/Jon Sanz/));
    await waitFor(() => expect(history()).toHaveLength(10));
    expect(read()).toEqual(["b11", "b10", "b9", "b8", "b7", "b6", "b5", "b4", "b3", "b2"]);
    await user.click(within(record()).getByRole("button", { name: "Show more bookings" }));

    await waitFor(() => expect(history()[11]).toHaveTextContent("Sep 1, 2026"));
    expect(history()).toHaveLength(12);
    expect(history()[10]).toHaveFocus();
    expect(within(record()).queryByRole("button", { name: "Show more bookings" })).not.toBeInTheDocument();
  });

  it("marks a time after midnight as the day after the booking's night", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    server.state.bookings[3] = booking("r4", "2026-10-03", "00:30", { serviceDate: "2026-10-02" });
    open();

    await user.click(await row(/Jon Sanz/));

    await waitFor(() => expect(history()[0]).toHaveTextContent("Oct 2, 2026"));
    expect(history()[0]).toHaveTextContent("next day");
  });

  it("takes the name and the contact off the screen when the record is erased elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const server = guestServer();
    open();
    await user.click(await row(/eva@example\.com/));
    await waitFor(() => expect(history()[0]).toHaveTextContent("Window table"));

    server.guest("g1").erased = true;
    await act(() => vi.advanceTimersByTimeAsync(30_000));

    expect(await within(record()).findByText("This guest no longer exists.")).toBeInTheDocument();
    await waitFor(() => expect(document.body).not.toHaveTextContent("eva@example.com"));
    expect(document.body).not.toHaveTextContent("Window table");
    expect(within(record()).queryByText("Eva Ruiz")).not.toBeInTheDocument();
    expect(rows()).toHaveLength(2);
    expect(server.searches().length).toBeGreaterThan(1);
  });

  it("shows a status the record reports later, without reading the bookings on a timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    const server = guestServer();
    open();
    await user.click(await row(/eva@example\.com/));
    await waitFor(() => expect(history()[0]).toHaveTextContent("Booked"));
    const reads = () => server.requests.filter((r) => r.path.includes("/reservations/")).length;
    const before = reads();

    server.state.bookings[1] = { ...server.state.bookings[1]!, status: "cancelled" };
    await act(() => vi.advanceTimersByTimeAsync(30_000));

    await waitFor(() => expect(history()[0]).toHaveTextContent("Cancelled"));
    expect(reads()).toBe(before);
  });

  it("says so when the guest picked from the list is already gone, and reads the list again", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    open();
    const jon = await row(/Jon Sanz/);

    server.guest("g3").erased = true;
    await user.click(jon);

    expect(await within(record()).findByText("This guest no longer exists.")).toBeInTheDocument();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(document.body).not.toHaveTextContent("jon@example.com");
  });

  it("offers to try again when the record cannot be loaded", async () => {
    const user = userEvent.setup();
    let failing = true;
    const server = guestServer({
      routes: {
        [`GET ${GUESTS}/g3`]: () => (failing ? { status: 500, body: { code: "transient" } } : server.detail("g3")),
      },
    });
    renderWithApp(<GuestsView venueId="v1" />);

    await user.click(await row(/Jon Sanz/));
    expect(await within(record()).findByText("Could not load this guest")).toBeInTheDocument();
    failing = false;
    await user.click(within(record()).getByRole("button", { name: "Try again" }));

    expect(await within(record()).findByRole("heading", { name: "Jon Sanz" })).toBeInTheDocument();
  });
});

describe("the keyboard", () => {
  it("goes to the record it opens, and back to its row with Escape or the back button", async () => {
    const user = userEvent.setup();
    guestServer();
    open();
    const jon = await row(/Jon Sanz/);

    jon.focus();
    await user.keyboard("{Enter}");
    expect(record()).toHaveFocus();
    expect(jon).toHaveAttribute("aria-current", "true");

    await user.keyboard("{Escape}");
    expect(jon).toHaveFocus();
    expect(within(record()).getByText("Choose a guest to see their record")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    await user.click(await within(record()).findByRole("button", { name: "Back to the list" }));
    expect(jon).toHaveFocus();
  });

  it("keeps the focus on the back button while the record arrives", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    let arrive = () => {};
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `${GUESTS}/g3`) await new Promise<void>((resolve) => (arrive = resolve));
      return real(input, init);
    });
    open();
    await user.click(await row(/Jon Sanz/));
    const back = within(record()).getByRole("button", { name: "Back to the list" });
    back.focus();

    await act(async () => arrive());

    await within(record()).findByRole("heading", { name: server.guest("g3").name });
    expect(back).toHaveFocus();
  });

  it("goes to the search box when the row is no longer in the list", async () => {
    const user = userEvent.setup();
    const server = guestServer();
    open();
    const jon = await row(/Jon Sanz/);

    server.guest("g3").erased = true;
    await user.click(jon);
    await waitFor(() => expect(jon).not.toBeInTheDocument());
    await user.keyboard("{Escape}");

    expect(search()).toHaveFocus();
  });
});

describe("what stays in the browser", () => {
  it("keeps the search and the open guest out of the address, the title and the storage", async () => {
    const user = userEvent.setup();
    guestServer();
    document.title = "Guests";
    open();
    await row(/Jon Sanz/);

    await user.type(search(), "jon@example.com{Enter}");
    await user.click(await row(/Jon Sanz/));
    await within(record()).findByRole("heading", { name: "Jon Sanz" });

    const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.title, window.location.href]);
    expect(stored).not.toMatch(/jon|g3/i);
  });
});
