import { db } from "./client";
import { backfillGuests } from "../lib/guests";
import { appliedMigration, migrateDb, newestMigration } from "./migrate";

await migrateDb();
console.log("migrations applied");
const backfill = await backfillGuests(db);
console.log(
  `guest backfill: ${backfill.createdGuests} guests created, ${backfill.linkedReservations} reservations linked`,
);
const applied = await appliedMigration(db.$client);
if (applied < newestMigration()) throw new Error(`the database is at migration ${applied}, before ${newestMigration()}`);
// scripts/instalar.sh takes an update for migrated only when it reads this line (ADR-0059).
console.log(`migrate: done, the database is at ${applied}`);
process.exit(0);
