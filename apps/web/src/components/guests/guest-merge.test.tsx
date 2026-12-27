import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { Role } from "@/lib/api";
import { AT_ONCE, doubleTap, holdTheClock } from "@/test/double-tap";
import { GUESTS, guestServer } from "@/test/guest-server";
import { renderWithApp, resetApiMocks } from "@/test/mock-api";
import { GuestsView } from "./guests-view";

afterEach(() => {
  vi.useRealTimers();
  resetApiMocks();
});

const record = () => screen.getByRole("region", { name: "Guest record" });
const list = () => screen.getByRole("region", { name: "Guest list" });
const rows = () => within(list()).queryAllByRole("button", { name: /Last activity/ });
const openButton = () => within(record()).findByRole("button", { name: "Merge a duplicate into this guest" });
const dialog = () => screen.getByRole("dialog");
const confirm = () => within(dialog()).getByRole("button", { name: "Merge records" });
const pick = async (user: ReturnType<typeof userEvent.setup>, contact: RegExp) =>
  user.click(await within(dialog()).findByRole("button", { name: contact }));

let app: ReturnType<typeof renderWithApp>;

async function openEva(role: Role = "admin") {
  const user = userEvent.setup();
  app = renderWithApp(
    <NavigationProvider value={{ goTo: vi.fn(), role }}>
      <GuestsView venueId="v1" />
    </NavigationProvider>,
  );
  await user.click(await within(list()).findByRole("button", { name: /eva@example\.com/ }));
  await within(record()).findByRole("heading", { name: "Eva Ruiz" });
  return user;
}

describe("merge", () => {
  it.each<Role>(["read", "write"])("is not offered to a %s role, which still sees what was merged", async (role) => {
    const server = guestServer({ role });
    server.guest("g3").merged = { into: "g1", moved: [] };
    await openEva(role);

    expect(await within(record()).findByText("jon@example.com")).toBeInTheDocument();
    expect(within(record()).queryByRole("button", { name: /merge/i })).not.toBeInTheDocument();
  });

  it.each(AT_ONCE)("takes no double tap for the answer to merging two records, and $by answers at once", async ({ answer }) => {
    holdTheClock();
    const server = guestServer();
    const user = await openEva();
    await user.click(await openButton());
    await pick(user, /\+34600123456/);
    await waitFor(() => expect(confirm()).toBeEnabled());

    await doubleTap(user, ["Merge records", "Choose another record"]);
    expect(server.writes()).toEqual([]);
    expect(dialog()).toHaveAccessibleDescription("Check what stays and what moves.");

    await answer(user, confirm());
    expect(await screen.findByText("Records merged")).toBeInTheDocument();
  });

  it("looks for the duplicate by the guest's name, without the guest itself", async () => {
    const server = guestServer();
    const user = await openEva();

    await user.click(await openButton());

    expect(within(dialog()).getByRole("searchbox")).toHaveValue("Eva Ruiz");
    expect(await within(dialog()).findByRole("button", { name: /\+34600123456/ })).toBeInTheDocument();
    expect(within(dialog()).queryByRole("button", { name: /eva@example\.com/ })).not.toBeInTheDocument();
    expect(server.searches()).toContainEqual({ name: "Eva Ruiz" });
  });

  it("says what stays, what leaves and what moves, then merges and shows the result", async () => {
    const server = guestServer();
    const user = await openEva();
    await user.click(await openButton());
    await pick(user, /\+34600123456/);

    expect(await within(dialog()).findByText("1 booking moves to the record that stays.")).toBeInTheDocument();
    expect(dialog()).toHaveAccessibleDescription("Check what stays and what moves.");
    const side = (label: string) => within(dialog()).getByText(label).nextElementSibling;
    expect(side("This record stays")).toHaveTextContent("eva@example.com");
    expect(side("This record leaves the list")).toHaveTextContent("+34600123456");
    expect(dialog()).toHaveTextContent("Later bookings made with its email or phone will be linked to the record that stays.");
    expect(dialog()).toHaveTextContent("You can undo this from the record that stays.");
    expect(server.writes()).toEqual([]);

    await user.click(confirm());

    expect(await screen.findByText("Records merged")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(server.writes()).toMatchObject([
      { method: "POST", path: `${GUESTS}/g2/merge`, body: { intoGuestId: "g1" }, headers: { "Idempotency-Key": expect.any(String) } },
    ]);
    await waitFor(() => expect(within(record()).getByText("Bookings").nextElementSibling).toHaveTextContent("3"));
    expect(within(record()).getByRole("button", { name: "Undo merge of +34600123456" })).toBeInTheDocument();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(within(list()).queryByText("+34600123456")).not.toBeInTheDocument();
    expect(await openButton()).toHaveFocus();
  });

  it("leaves nothing about any guest in memory once the screen is closed", async () => {
    guestServer();
    const user = await openEva();
    await user.click(await openButton());
    await pick(user, /\+34600123456/);
    await waitFor(() => expect(confirm()).toBeEnabled());
    await user.click(confirm());
    await user.click(await within(record()).findByRole("button", { name: "Undo merge of +34600123456" }));
    await user.click(within(dialog()).getByRole("button", { name: "Undo merge" }));
    await screen.findByText("Merge undone");

    app.unmount();

    const held = () =>
      JSON.stringify([
        app.queryClient.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]),
        app.queryClient.getMutationCache().getAll().map((mutation) => mutation.state.data),
      ]);
    await waitFor(() => expect(held()).not.toMatch(/Eva|example\.com|34600123456|Window table/));
  });

  it("cannot be confirmed until the duplicate has been read", async () => {
    guestServer({ routes: { [`GET ${GUESTS}/g2`]: { status: 500, body: { code: "transient" } } } });
    const user = await openEva();
    await user.click(await openButton());
    await pick(user, /\+34600123456/);

    expect(await within(dialog()).findByText("Could not load this guest")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
  });

  it("shows the API's error in the dialog, reads again, and retries with the same key", async () => {
    let refuse = true;
    const server = guestServer({
      routes: {
        [`POST ${GUESTS}/g2/merge`]: () =>
          refuse ? { status: 409, body: { code: "venue_busy" } } : { body: server.detail("g1").body },
      },
    });
    const user = await openEva();
    await user.click(await openButton());
    await pick(user, /\+34600123456/);
    await within(dialog()).findByText("1 booking moves to the record that stays.");
    const reads = () => [server.calls("GET", GUESTS).length, server.calls("GET", `${GUESTS}/g1`).length];
    const before = reads();

    await user.click(confirm());

    expect(await within(dialog()).findByText(/Another change is still being saved/)).toBeInTheDocument();
    await waitFor(() => {
      expect(reads()[0]).toBeGreaterThan(before[0]!);
      expect(reads()[1]).toBeGreaterThan(before[1]!);
    });
    refuse = false;
    await user.click(confirm());
    await screen.findByText("Records merged");

    const keys = server.writes().map((w) => w.headers["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("uses another key for another pair, and the same one on coming back to a pair", async () => {
    const server = guestServer({
      routes: {
        [`POST ${GUESTS}/g2/merge`]: { status: 409, body: { code: "venue_busy" } },
        [`POST ${GUESTS}/g3/merge`]: { status: 409, body: { code: "venue_busy" } },
      },
    });
    const user = await openEva();
    await user.click(await openButton());
    const tryMerge = async (contact: RegExp) => {
      await pick(user, contact);
      await waitFor(() => expect(confirm()).toBeEnabled());
      const sent = server.writes().length;
      await user.click(confirm());
      await waitFor(() => expect(server.writes()).toHaveLength(sent + 1));
      await within(dialog()).findByRole("alert");
      await user.click(within(dialog()).getByRole("button", { name: "Choose another record" }));
      expect(within(dialog()).queryByRole("alert")).not.toBeInTheDocument();
    };

    await tryMerge(/\+34600123456/);
    await user.click(within(dialog()).getByRole("button", { name: "Clear search" }));
    await tryMerge(/jon@example\.com/);
    await tryMerge(/\+34600123456/);

    const [first, other, again] = server.writes().map((w) => w.headers["Idempotency-Key"]);
    expect(other).not.toBe(first);
    expect(again).toBe(first);
  });

  it("closes with Escape and leaves the record open, with the focus back on the button", async () => {
    guestServer();
    const user = await openEva();
    const merge = await openButton();
    await user.click(merge);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(record()).getByRole("heading", { name: "Eva Ruiz" })).toBeInTheDocument();
    await waitFor(() => expect(merge).toHaveFocus());
  });
});

describe("unmerge", () => {
  const merged = () => {
    const server = guestServer();
    server.guest("g3").merged = { into: "g1", moved: ["r4"] };
    server.guest("g3").bookings = [];
    server.guest("g1").bookings.push("r4");
    return server;
  };
  const undo = () => within(record()).findByRole("button", { name: "Undo merge of jon@example.com" });

  it("says what goes back, then restores the guest and puts the focus on the record", async () => {
    const server = merged();
    const user = await openEva();

    await user.click(await undo());
    expect(dialog()).toHaveTextContent(
      "Jon Sanz returns to the guest list, with the bookings that now have its email or phone, or those of a record merged into it before.",
    );
    expect(dialog()).toHaveTextContent("jon@example.com");
    expect(server.writes()).toEqual([]);
    await user.click(within(dialog()).getByRole("button", { name: "Undo merge" }));

    expect(await screen.findByText("Merge undone")).toBeInTheDocument();
    expect(server.writes()).toMatchObject([{ method: "POST", path: `${GUESTS}/g3/unmerge` }]);
    await waitFor(() => expect(within(record()).queryByText("Merged records")).not.toBeInTheDocument());
    expect(await within(list()).findByRole("button", { name: /jon@example\.com/ })).toBeInTheDocument();
    await waitFor(() => expect(record()).toHaveFocus());
  });

  it("does nothing when cancelled", async () => {
    const server = merged();
    const user = await openEva();
    const button = await undo();

    await user.click(button);
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));

    expect(server.writes()).toEqual([]);
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("shows the API's error and reads the record again", async () => {
    const server = merged();
    const user = await openEva();
    await user.click(await undo());

    // Someone else undid it while the dialog was open.
    delete server.guest("g3").merged;
    await user.click(within(dialog()).getByRole("button", { name: "Undo merge" }));

    expect(await within(dialog()).findByText("This guest has not been merged.")).toBeInTheDocument();
    await waitFor(() => expect(within(record()).queryByText("Merged records")).not.toBeInTheDocument());
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(record()).toHaveFocus());
  });
});
