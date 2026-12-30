import { nightOfDateTime } from "@/lib/night";
import type { MockResponse, RecordedRequest } from "./mock-api";

/** A booking as the server holds it: from its start, for the minutes it was given, whatever the venue sets now. */
export interface HeldBooking {
  date: string;
  time: string;
  minutes: number;
  table: string;
  name: string;
  status?: "booked" | "seated";
  /** A party still at its table after its time: it keeps it (C159). */
  overstayed?: boolean;
}

const instant = (date: string, time: string) => Date.parse(`${date}T${time}:00Z`);
const query = (req: RecordedRequest) => new URLSearchParams(req.path.split("?")[1]);

/** The floor and the agenda reads of venue `v1`, answered as the server answers them. */
export function fakeRoom(tableIds: string[], bookings: HeldBooking[], dayChangeTime: string) {
  const floor = (req: RecordedRequest): MockResponse => {
    const at = instant(query(req).get("date")!, query(req).get("time")!);
    return {
      body: {
        tables: tableIds.map((id) => {
          const held = bookings.find((b) => {
            const from = instant(b.date, b.time);
            return b.table === id && from <= at && (b.overstayed || at < from + b.minutes * 60_000);
          });
          return { id, occupied: held !== undefined, guestName: held?.name };
        }),
      },
    };
  };
  const agenda = (req: RecordedRequest): MockResponse => ({
    body: {
      reservations: bookings
        .filter((b) => nightOfDateTime(b.date, b.time, dayChangeTime) === query(req).get("night"))
        .map((b, i) => ({
          id: `r${i}`,
          date: b.date,
          time: b.time,
          status: b.status ?? "booked",
          partySize: 2,
          tables: [b.table],
          guest: { name: b.name },
        })),
    },
  });
  return { "GET /v1/venues/v1/floor": floor, "GET /v1/venues/v1/agenda": agenda };
}
