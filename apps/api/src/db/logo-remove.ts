// pnpm --filter @opencovers/api logo:remove -- PUBLIC_ID. The operator's takedown of an uploaded logo (ADR-0042,
// C122). It deletes the stored bytes and raises the version, and prints the id and a count, never the venue.
// Exits 1 when no logo has that id or it is already gone, so a second run changes nothing and says so.
import { takeDownLogo } from "../lib/logo";
import { db } from "./client";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.length !== 1) {
  console.error("usage: pnpm --filter @opencovers/api logo:remove -- PUBLIC_ID");
  process.exit(2);
}
const publicId = args[0]!;
const removed = await takeDownLogo(db, publicId);
console.log(`logo:remove ${publicId}: ${removed ? 1 : 0} logo removed`);
if (!removed) console.error("no stored logo has this public id, or it was already removed");
process.exit(removed ? 0 : 1);
