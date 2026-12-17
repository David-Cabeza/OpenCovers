// Seeds two invented venues and an admin key for each, and a write key for the first, for `scripts/verify-flow.mjs` (docs/feature-map.md).
// Local and CI use only: it refuses NODE_ENV=production and writes to the database DATABASE_URL names, so point it at
// a database you can throw away.
//
//   pnpm --filter @opencovers/api db:migrate && pnpm --filter @opencovers/api verify:seed
//
// Prints KEY=value lines on stdout: the two venue ids and the two keys. The keys are random, belong to this database
// and are shown once. Running it again makes new keys and keeps the venues.
import { randomBytes } from "node:crypto";
import { db } from "../src/db/client";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed verification data with NODE_ENV=production.");
  process.exit(1);
}

const A = "verify-a";
const B = "verify-b";

// Enabled, so a key can book (C108). The notice address is invented and no mail leaves. One service that runs all
// day, so a walk-in and a seat from the waitlist work at any hour the check runs.
for (const [id, name] of [[A, "Verify A"], [B, "Verify B"]] as const) {
  await db
    .insert(venues)
    .values({ id, name, timezone: "Europe/Madrid", enabled: true, noticeAddress: "avisos@example.invalid" })
    .onConflictDoNothing();
  await db.insert(services).values({ venueId: id, name: "Todo el dia", openStart: "00:00", openEnd: "24:00" }).onConflictDoNothing();
  await db
    .insert(tables)
    .values(
      [2, 2, 4, 4].map((seats, i) => ({ id: `t${i + 1}`, venueId: id, name: `Mesa ${i + 1}`, seats })),
    )
    .onConflictDoNothing();
}

const keyA = `oc_verify_${randomBytes(18).toString("hex")}`;
const keyB = `oc_verify_${randomBytes(18).toString("hex")}`;
const keyW = `oc_verify_${randomBytes(18).toString("hex")}`;
for (const [key, venue, principal, role] of [
  [keyA, A, "verify-a", "admin"],
  [keyB, B, "verify-b", "admin"],
  [keyW, A, "verify-a-write", "write"],
] as const) {
  const made = await addKey(db, key, principal, [venue], role);
  if (!made.ok) throw new Error(`could not register a key: ${made.code}`);
}

console.log(`VERIFY_VENUE_ID=${A}`);
console.log(`VERIFY_OTHER_VENUE_ID=${B}`);
console.log(`VERIFY_ADMIN_KEY=${keyA}`);
console.log(`VERIFY_OTHER_ADMIN_KEY=${keyB}`);
console.log(`VERIFY_WRITE_KEY=${keyW}`);
process.exit(0);
