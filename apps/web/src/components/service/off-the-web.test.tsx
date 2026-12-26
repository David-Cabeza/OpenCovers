// A table whose party ran over is not sold online until somebody marks it, and the Service screen says so.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationProvider } from "@/components/layout/navigation";
import type { FloorTable, Reservation } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { ServiceView } from "./service-view";

const TODAY = "2026-12-10";
const NAMES = ["Ana", "Bo"];

function setup(over: number, { online = {}, services }: { online?: object; services?: object } = {}) {
  const gone = new Set<string>();
  const parties = NAMES.slice(0, over).map((name, i) => ({
    id: `r${i}`, venueId: "v1", date: TODAY, time: "12:40", service: "day", partySize: 2, status: "seated", version: 2,
    bookedVia: "staff", guest: { name }, tables: [`t${i}`], overdueMinutes: 25,
  }) as Reservation);
  const now = (r: Reservation) => (gone.has(r.id) ? { ...r, status: "attended", overdueMinutes: null } : r);
  const api = mockApi({
    "GET /v1/venues/v1/config": { body: { enabled: true, dayChangeTime: "00:00", slotIntervalMinutes: 30, leadTimeMinutes: 0, lastSeatingOffsetMinutes: 0, blockedDates: [] } },
    "GET /v1/venues/v1/services": services ?? { body: { services: [{ name: "day", openStart: "13:00", openEnd: "23:00", days: [1, 2, 3, 4, 5, 6, 7] }] } },
    "GET /v1/venues/v1/online-booking": { body: { enabled: true, services: null, weekdays: null, minPartySize: 1, maxPartySize: 8, leadTimeMinutes: 0, ...online } },
    "GET /v1/venues/v1/agenda": () => ({ body: { reservations: parties.map(now) } }),
    "GET /v1/venues/v1/floor": () => ({
      body: {
        tables: NAMES.map((name, i): FloorTable => ({
          id: `t${i}`, name: `Mesa ${i}`, seats: 2, zone: "", shape: "round", posX: i * 200, posY: 0, rotation: 0,
          ...(i < over && !gone.has(`r${i}`) ? { occupied: true, reservationId: `r${i}`, partySize: 2, guestName: name, overdueMinutes: 25 } : { occupied: false }),
        })),
      },
    }),
    "GET /v1/venues/v1/floor-items": { body: { items: [] } },
    ...Object.fromEntries(parties.map((r) => [`POST /v1/venues/v1/reservations/${r.id}/status`, () => {
      gone.add(r.id);
      return { body: now(r) };
    }])),
  });
  const { queryClient } = renderWithApp(
    <NavigationProvider value={{ goTo: () => {}, role: "write" }}>
      <ServiceView venueId="v1" />
    </NavigationProvider>,
  );
  const read = (what: string, status: string) =>
    waitFor(() => expect(queryClient.getQueryState([what, "v1"])?.status).toBe(status));
  return { user: userEvent.setup(), api, read };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T15:05:00`));
});
afterEach(() => {
  vi.useRealTimers();
  resetApiMocks();
});

const notice = (text: string | RegExp) => screen.queryByRole("button", { name: text });

describe.each([
  {
    locale: "es", mark: "Marcar como atendida", list: "Reservas de esta noche", back: "Volver a la lista",
    one: "La web no ofrece hoy 1 mesa: está sin marcar como atendida.",
    two: "La web no ofrece hoy 2 mesas: están sin marcar como atendidas.",
  },
  {
    locale: "en", mark: "Mark as attended", list: "Tonight's reservations", back: "Back to the list",
    one: "1 table is not offered online today: it is not marked as attended.",
    two: "2 tables are not offered online today: they are not marked as attended.",
  },
] as const)("what the web leaves out, in $locale", ({ locale, one, two, mark, list, back }) => {
  beforeEach(() => useUiStore.setState({ locale }));
  afterEach(() => {
    useUiStore.setState({ locale: "en" });
  });

  it("counts the tables, leads to their parties, and goes as they are marked", async () => {
    const { user } = setup(2);
    const said = await screen.findByRole("button", { name: two });
    // Read out when it comes: it is inside a live region.
    expect(said.closest("[role=status]")).toHaveTextContent(two);

    for (const [name, now, left] of [["Ana", two, one], ["Bo", one, null]] as const) {
      await user.click(screen.getByRole("button", { name: now }));
      const rows = screen.getByRole("region", { name: list });
      await user.click(within(rows).getByRole("button", { name: new RegExp(name) }));
      await user.click(within(rows).getByRole("button", { name: mark }));
      await waitFor(() => expect(notice(now)).not.toBeInTheDocument());
      if (left) expect(notice(left)).toBeInTheDocument();
      await user.click(within(rows).getByRole("button", { name: back }));
    }
    expect(document.querySelector("[role=status]:not(:empty) button")).toBeNull();
  });
});

describe("what the web leaves out", () => {
  it("is not said where the web does not sell", async () => {
    const { read } = setup(2, { online: { enabled: false } });
    expect(await screen.findByRole("button", { name: "2 over time" })).toBeEnabled();
    await read("online-booking", "success");
    await read("services", "success");
    expect(notice(/online/)).not.toBeInTheDocument();
  });

  it("is not said while the hours are not known", async () => {
    const { read } = setup(2, { services: { status: 500, body: {} } });
    expect(await screen.findByRole("button", { name: "2 over time" })).toBeEnabled();
    await read("online-booking", "success");
    await read("services", "error");
    expect(notice(/online/)).not.toBeInTheDocument();
  });

  it("asks nothing more while nobody has run over", async () => {
    const { api } = setup(0);
    expect(await screen.findByRole("button", { name: "0 over time" })).toBeDisabled();
    await screen.findByRole("button", { name: /Mesa 0/ });
    expect(api.calls("GET", "/v1/venues/v1/online-booking")).toEqual([]);
    expect(notice(/online/)).not.toBeInTheDocument();
  });
});
