import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { Reservation } from "@/lib/api";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { ServiceView } from "./service-view";

const booking = (name: string, time: string, over: Partial<Reservation> = {}) =>
  ({
    id: name, venueId: "v1", date: "2030-01-01", time, service: "dinner", partySize: 2, status: "booked",
    version: 1, bookedVia: "staff", guest: { name, contact: "" }, tables: [], ...over,
  }) as unknown as Reservation;

const list = () => screen.getByRole("region", { name: "Tonight's reservations" });
const chip = (name: string) => within(screen.getByRole("group", { name: "Right now" })).getByRole("button", { name });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // 21:00 on 1 January at the venue, whatever the time zone of the machine.
  vi.setSystemTime(new Date("2030-01-02T02:00:00Z"));
});

afterEach(() => {
  resetApiMocks();
  vi.useRealTimers();
});

describe("the guests the room is waiting for without word", () => {
  it("are counted from the first minute past their time, apart from those who said they are late", async () => {
    const reservations = [
      booking("Ana", "21:00"),
      booking("Berta", "20:30", { lateMinutes: 15 }),
      booking("Carla", "22:00"),
      booking("Dora", "20:00", { status: "seated" }),
      booking("Eva", "20:00", { status: "cancelled" }),
    ];
    const api = mockApi({
      "GET /v1/venues": { body: { venues: [{ id: "v1", name: "Venue", timezone: "America/New_York" }] } },
      "GET /v1/venues/v1/agenda": { body: { reservations } },
      "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    });
    renderWithApp(
      <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
        <ServiceView venueId="v1" />
      </NavigationProvider>,
    );
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await within(await screen.findByRole("region", { name: "Tonight's reservations" })).findByRole("button", { name: /Ana/ });
    expect(chip("0 not arrived, no notice")).toBeDisabled();
    expect(within(list()).getByRole("button", { name: /Ana/ })).not.toHaveTextContent("Due");

    await wait(90_000);
    expect(chip("1 running late")).toBeEnabled();
    await user.click(chip("1 not arrived, no notice"));

    expect(within(list()).getByRole("button", { name: /Ana/ })).toHaveTextContent("Due 1 min ago");
    for (const other of [/Berta/, /Carla/, /Dora/]) {
      expect(within(list()).queryByRole("button", { name: other })).not.toBeInTheDocument();
    }
    await user.click(chip("1 running late"));
    const late = within(list()).getByRole("button", { name: /Berta/ });
    expect(late).toHaveTextContent("15 min late");
    expect(late).not.toHaveTextContent("Due");
    expect(within(list()).queryByRole("button", { name: /Ana/ })).not.toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });
});
