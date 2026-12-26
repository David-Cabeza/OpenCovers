// The Service screen says as a fact that the web leaves a table out, so every case where that is false counts.
import { describe, expect, it } from "vitest";
import type { FloorTable, Reservation, Service, VenueConfig } from "@/lib/api";
import type { OnlineBooking } from "@/lib/online-booking";
import { tablesOffTheWeb, type WebSales } from "./off-the-web";

// A Thursday.
const NIGHT = "2026-12-10";
const NEXT = "2026-12-11";
const DINNER: Service = { name: "dinner", openStart: "20:00", openEnd: "23:00", days: [4] };

const table = (id: string, over: Partial<FloorTable> = {}) =>
  ({ id, name: id, seats: 4, zone: "", occupied: true, reservationId: `r-${id}`, overdueMinutes: 5, ...over }) as FloorTable;
const booked = (time: string, over: Partial<Reservation> = {}) =>
  ({ id: "next", date: NIGHT, time, partySize: 2, status: "booked", tables: ["1"], ...over }) as Reservation;

function ids({ config, online, time = "15:05", date = NIGHT, ...over }: Partial<Omit<WebSales, "config" | "online" | "now">> & {
  config?: Partial<VenueConfig>;
  online?: Partial<OnlineBooking>;
  time?: string;
  date?: string;
} = {}) {
  return tablesOffTheWeb({
    tables: [table("1")],
    reservations: [],
    services: [DINNER],
    config: {
      enabled: true, capabilities: { enforcesEnabled: true }, slotIntervalMinutes: 30, leadTimeMinutes: 0,
      lastSeatingOffsetMinutes: 0, blockedDates: [], dayChangeTime: "05:00", ...config,
    } as VenueConfig,
    online: { enabled: true, services: null, weekdays: null, minPartySize: 1, maxPartySize: 8, leadTimeMinutes: 0, ...online } as OnlineBooking,
    now: { night: NIGHT, date, time },
    ...over,
  }).map((x) => x.id);
}

describe("the tables the web leaves out because nobody marked them", () => {
  it("are those of a party that ran over, while the web still has times tonight", () => {
    expect(ids({ tables: [table("1"), table("2"), table("3", { overdueMinutes: null }), table("4", { occupied: false, overdueMinutes: undefined })] })).toEqual(["1", "2"]);
  });

  it.each<[string, Parameters<typeof ids>[0]]>([
    ["the web is off", { online: { enabled: false } }],
    ["the venue takes no bookings", { config: { enabled: false } }],
    ["the night is blocked", { config: { blockedDates: [{ from: "2026-12-08", to: NIGHT }] } }],
    ["the web does not sell the service", { online: { services: ["lunch"] } }],
    ["the web does not sell that weekday", { online: { weekdays: [5, 6] } }],
    ["the service does not open that weekday", { services: [{ ...DINNER, days: [5] }] }],
    ["the last time has begun", { time: "22:30" }],
    ["the last seating has begun", { time: "22:00", config: { lastSeatingOffsetMinutes: 60 } }],
    ["the lead time of the venue leaves no time", { time: "20:35", config: { leadTimeMinutes: 120 } }],
    ["the lead time of the web leaves no time", { time: "20:35", online: { leadTimeMinutes: 120 } }],
    ["the web takes only larger parties", { online: { minPartySize: 5 } }],
    ["the service takes only larger parties", { services: [{ ...DINNER, minPartySize: 5 }] }],
    ["the service and the web take no party in common", { services: [{ ...DINNER, maxPartySize: 2 }], online: { minPartySize: 3 } }],
    ["the table is booked for the hours left", { reservations: [booked("21:00")] }],
    ["the time left belongs to the next night", { services: [{ ...DINNER, openStart: "05:00", openEnd: "07:00", days: [5] }] }],
    ["the hours of another service that opens first take the time", {
      services: [{ ...DINNER, name: "all", openStart: "19:59", minPartySize: 5 }, DINNER],
    }],
  ])("are none when %s", (_, given) => {
    expect(ids(given)).toEqual([]);
  });

  it.each<[string, Parameters<typeof ids>[0]]>([
    ["the last time is still ahead", { time: "22:29" }],
    ["a party fits before the booking that waits", { reservations: [booked("22:00")] }],
    ["a shorter turn fits before the booking that waits", {
      reservations: [booked("21:00")], config: { turnTimes: [{ upTo: 2, minutes: 60 }, { upTo: 8, minutes: 120 }] },
    }],
    ["the booking of those hours is at another table, or is over", {
      reservations: [booked("21:00", { tables: ["2"] }), booked("21:00", { status: "cancelled" })],
    }],
    ["the service runs past midnight", { date: NEXT, time: "00:20", services: [{ ...DINNER, openEnd: "02:00" }] }],
    ["the service opens after midnight", { services: [{ ...DINNER, openStart: "00:30", openEnd: "02:00", days: [5] }] }],
  ])("are there when %s", (_, given) => {
    expect(ids(given)).toEqual(["1"]);
  });
});
