import type { Reservation } from "@/lib/api";

type Seating = { id: string; seats: number };

export const seatsOf = (tableIds: readonly string[], tables: readonly Seating[]) =>
  tables.filter((table) => tableIds.includes(table.id)).reduce((sum, table) => sum + table.seats, 0);

/** How many of the party the tables do not seat. No table at all is a different state, and answers 0. */
export const seatsMissing = (partySize: number, tableIds: readonly string[], tables: readonly Seating[]) =>
  tableIds.length === 0 ? 0 : Math.max(0, partySize - seatsOf(tableIds, tables));

/** The same for a booking still to come or seated. 0 while `tables` does not list one it holds: its seats are unknown. */
export function bookingSeatsMissing(r: Reservation, tables: readonly Seating[]): number {
  const held = r.tables ?? [];
  if (r.status !== "booked" && r.status !== "seated") return 0;
  if (!held.every((id) => tables.some((table) => table.id === id))) return 0;
  return seatsMissing(r.partySize, held, tables);
}

/** Whether tables are in two zones or more. Those without a zone are one, and extra spaces do not make another (C127). */
export const hasZones = (tables: { zone: string }[]) =>
  new Set(tables.map(({ zone }) => zone.trim().replace(/\s+/g, " "))).size > 1;
