// A write around the engine, for a test that needs a state the API will not create (a booking in the past, say).
import { sql, type SQL } from "drizzle-orm";
import { db } from "../src/db/client";
import { reservations } from "../src/db/schema";

/**
 * Writes reservations by SQL and has their allocations follow in the same transaction: the database refuses one
 * without the other (ADR-0049).
 */
export async function writeStored(values: Partial<typeof reservations.$inferInsert>, where: SQL | undefined) {
  await db.transaction(async (tx) => {
    const written = await tx.update(reservations).set(values).where(where).returning({ id: reservations.id });
    for (const { id } of written) {
      await tx.execute(sql`
        update table_allocations a
        set starts_at = r.starts_at, ends_at = r.ends_at, venue_id = r.venue_id, active = r.status in ('booked', 'seated')
        from reservations r where r.id = ${id} and a.reservation_id = r.id`);
    }
  });
}
