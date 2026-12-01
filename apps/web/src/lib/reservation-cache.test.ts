import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { Reservation } from "./api";
import { rememberReservation } from "./reservation-cache";

const booking = (changes: Partial<Reservation> = {}): Reservation => ({
  id: "r1",
  venueId: "v1",
  date: "2026-12-25",
  serviceDate: "2026-12-25",
  time: "23:30",
  service: "dinner",
  partySize: 2,
  status: "booked",
  version: 1,
  bookedVia: "staff",
  guest: {},
  ...changes,
});

const NIGHT = ["agenda", "v1", "2026-12-25"];
const UNCLOSED = ["agenda", "v1", "unclosed", "2026-12-26"];

function cached() {
  const client = new QueryClient();
  client.setQueryData(NIGHT, { reservations: [booking()] });
  client.setQueryData(UNCLOSED, { reservations: [booking()] });
  const list = (key: unknown[]) => client.getQueryData<{ reservations: Reservation[] }>(key)?.reservations;
  return { client, list };
}

describe("a saved reservation in the cached lists", () => {
  it("stays on its night when it moves past midnight, on the next calendar date", () => {
    const { client, list } = cached();
    const saved = booking({ date: "2026-12-26", time: "00:15", version: 2 });

    rememberReservation(client, "v1", saved);

    expect(list(NIGHT)).toEqual([saved]);
  });

  it("leaves the list of a night it has left, and stays in a list that spans nights", () => {
    const { client, list } = cached();
    const saved = booking({ date: "2026-12-26", serviceDate: "2026-12-26", time: "20:00", version: 2 });

    rememberReservation(client, "v1", saved);

    expect(list(NIGHT)).toEqual([]);
    expect(list(UNCLOSED)).toEqual([saved]);
  });
});
