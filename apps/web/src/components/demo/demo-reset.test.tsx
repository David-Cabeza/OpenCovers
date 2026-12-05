import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";
import { loadPage } from "@/lib/load-page";
import { useUiStore } from "@/stores/ui-store";
import { Dashboard } from "@/components/dashboard";

vi.mock("@/lib/load-page", () => ({ loadPage: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { email: "ana@example.com" } } }), signOut: vi.fn() },
}));
// A screen with something typed into it and not saved.
vi.mock("../agenda/agenda-view", () => ({ AgendaView: () => <input aria-label="draft" /> }));

const status = (venueId: string) => ({ enabled: true, googleEnabled: false, venueId, bookingKey: `pk_${venueId}` });
const venue = (id: string, name: string) => ({ id, name, timezone: "Europe/Madrid", role: "admin" });

/** A demo instance whose visitor owns the sandbox `current()` and is also a member of `other`. */
function demo(reset: () => MockResponse, current: () => string = () => "v1") {
  return mockApi({
    "GET /api/demo/status": () => ({ body: status(current()) }),
    "GET /v1/venues": () => ({ body: { venues: [venue("other", "Other"), venue(current(), "Mine")] } }),
    "POST /api/demo/reset": reset,
  });
}

/** Changes how the mocked API answers the reset itself, for what `mockApi` cannot say: a header, or no answer. */
function onPost(change: (answer: () => Promise<Response>) => Promise<Response>) {
  const mocked = vi.mocked(fetch);
  const real = mocked.getMockImplementation()!;
  mocked.mockImplementation((input, init) => (init?.method === "POST" ? change(() => real(input, init)) : real(input, init)));
}

async function confirmReset() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Reset my demo" }));
  await user.click(screen.getByRole("button", { name: "Delete and start over" }));
  return user;
}

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({ venueId: "v1" });
});
afterEach(() => {
  vi.mocked(loadPage).mockClear();
  window.history.replaceState(null, "", "/");
  resetApiMocks();
});

describe("Reset my demo", () => {
  it("asks first, says what goes, and sends nothing when the visitor keeps the demo", async () => {
    const api = demo(() => ({ body: status("v2") }));
    const user = userEvent.setup();
    renderWithApp(<Dashboard />);
    await user.click(await screen.findByRole("button", { name: "Reset my demo" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/bookings, guests, API keys and booking widget link are deleted.*Team members are removed/);
    await user.click(screen.getByRole("button", { name: "Keep this demo" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.writes()).toHaveLength(0);
  });

  it("chooses the new restaurant, forgets the old tour and starts the app again", async () => {
    let current = "v1";
    const api = demo(
      () => {
        current = "v2";
        return { body: status("v2") };
      },
      () => current,
    );
    window.localStorage.setItem("oc-demo-checklist:v1", '["move"]');
    window.localStorage.setItem("oc-demo-folded:v1", "1");
    window.history.replaceState(null, "", "/?date=2099-12-05");
    renderWithApp(<Dashboard />);
    await confirmReset();
    await waitFor(() => expect(loadPage).toHaveBeenCalledWith("/?reset"));
    expect(api.calls("POST", "/api/demo/reset")[0]!.body).toEqual({ venueId: "v1" });
    // The dashboard has had its turn to put another venue back, and has not.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(useUiStore.getState().venueId).toBe("v2");
    expect(JSON.parse(window.localStorage.getItem("opencovers-ui")!).state.venueId).toBe("v2");
    expect(window.localStorage.getItem("oc-demo-checklist:v1")).toBeNull();
    expect(window.localStorage.getItem("oc-demo-folded:v1")).toBeNull();
  });

  it("is not offered on a venue the visitor does not own", async () => {
    demo(() => ({ body: status("v2") }));
    useUiStore.setState({ venueId: "other" });
    renderWithApp(<Dashboard />);
    await screen.findByRole("region", { name: "Demo sandbox" });
    await screen.findByLabelText("draft");
    expect(screen.queryByRole("button", { name: "Reset my demo" })).not.toBeInTheDocument();
  });

  it("cannot be sent twice or closed while it runs", async () => {
    demo(() => ({ body: status("v2") }));
    onPost(() => new Promise<Response>(() => {}));
    renderWithApp(<Dashboard />);
    const user = await confirmReset();
    expect(screen.getByRole("button", { name: "Delete and start over" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep this demo" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toHaveTextContent("Resetting your demo");
  });

  it.each([
    [429, "demo_reset_limit", "Try again later."],
    [429, "demo_busy", "Try again in a minute."],
    [403, "demo_full", "no room for a new trial restaurant"],
    [403, "forbidden", "not allowed to reset"],
    [401, "unauthorized", "sign in again"],
    [400, "invalid_request", "was not accepted"],
    [503, "venue_busy", "busy with another change"],
    [404, "venue_not_found", "no longer your demo"],
    [409, "demo_reset_in_progress", "Another reset of this demo is running"],
    [500, "error", "could not tell whether the demo was reset"],
  ])("says what to do after %i %s", async (code, name, text) => {
    demo(() => ({ status: code, body: { code: name } }));
    renderWithApp(<Dashboard />);
    await confirmReset();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(text);
    expect(alert).toHaveFocus();
    expect(loadPage).not.toHaveBeenCalled();
    expect(useUiStore.getState().venueId).toBe("v1");
  });

  it.each([
    ["60", "Try again in 1 minute."],
    ["3600", "Try again in 60 minutes."],
    ["82801", "Try again in 24 hours."],
  ])("gives the wait of the day's limit from Retry-After %s", async (seconds, text) => {
    demo(() => ({ status: 429, body: { code: "demo_reset_limit" } }));
    onPost(async (answer) => {
      const res = await answer();
      res.headers.set("Retry-After", seconds);
      return res;
    });
    renderWithApp(<Dashboard />);
    await confirmReset();
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
  });

  it.each([
    ["the answer is lost", async () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a plain-text 500 follows the replacement", async () => new Response("Internal Server Error", { status: 500 })],
    ["a repeat finds the old sandbox gone", async () => Response.json({ code: "venue_not_found" }, { status: 404 })],
    ["another request replaced it", async () => Response.json({ code: "demo_reset_in_progress" }, { status: 409 })],
  ])("moves to the new restaurant when %s", async (_, answer) => {
    let current = "v1";
    demo(
      () => ({}),
      () => current,
    );
    onPost(() => {
      current = "v2";
      return answer();
    });
    renderWithApp(<Dashboard />);
    await confirmReset();
    await waitFor(() => expect(loadPage).toHaveBeenCalled());
    expect(useUiStore.getState().venueId).toBe("v2");
  });

  it("says so on the page loaded after a reset, and takes the mark out of the address", async () => {
    demo(() => ({}));
    window.history.replaceState(null, "", "/?reset");
    renderWithApp(<Dashboard />);
    expect(await screen.findByText("This is your new trial restaurant.")).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("drops what was typed on one venue's screen when the venue changes", async () => {
    demo(() => ({}));
    const user = userEvent.setup();
    renderWithApp(<Dashboard />);
    await user.type(await screen.findByLabelText("draft"), "unsaved");
    act(() => useUiStore.getState().setVenue("other"));
    expect(screen.getByLabelText("draft")).toHaveValue("");
  });
});
