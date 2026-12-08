// pnpm --filter @opencovers/api blocked:export -- --key-file PATH|- --venue VENUE_ID --reason "REF" [--subject ID]
// The operator's export of a venue's sealed rows (ADR-0045, C135). The private key comes from a file or, with `-`, from
// standard input, never from the environment. The opened rows go to standard output as JSON; standard error carries
// counts, kinds and ids only. Exit 0 when the export ran, 1 when nothing could be opened, 2 on a usage error.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { EXPORT_REASON_MAX, exportBlocked, readPrivateKey } from "../lib/blocked-export";
import { db } from "./client";

const USAGE =
  'usage: pnpm --filter @opencovers/api blocked:export -- --key-file PATH|- --venue VENUE_ID --reason "REFERENCE" [--subject SUBJECT_ID]';

function fail(code: 1 | 2, message: string): never {
  console.error(`blocked:export: ${message}`);
  if (code === 2) console.error(USAGE);
  process.exit(code);
}

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      "key-file": { type: "string" },
      venue: { type: "string" },
      reason: { type: "string" },
      subject: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  }).values;
} catch {
  fail(2, "unknown or malformed argument");
}

const venueId = parsed.venue?.trim();
const reason = parsed.reason?.trim();
const subjectId = parsed.subject === undefined ? null : parsed.subject.trim();
if (!venueId) fail(2, "--venue is required");
if (!reason) fail(2, "--reason is required: the reference of the request this export answers");
if (reason.length > EXPORT_REASON_MAX) fail(2, `--reason is longer than ${EXPORT_REASON_MAX} characters`);
if (subjectId === "") fail(2, "--subject is empty");
if (!parsed["key-file"]) fail(2, "--key-file is required: a path to the private key, or - to read it from standard input");

let keyText: string;
try {
  keyText = readFileSync(parsed["key-file"] === "-" ? 0 : parsed["key-file"], "utf8");
} catch {
  fail(2, "the private key could not be read");
}
const privateKey = readPrivateKey(keyText);
if (!privateKey) fail(2, "the private key is not an X25519 private key in PEM or base64 PKCS#8");

const result = await exportBlocked(db, { privateKey, venueId, reason, subjectId });
if (!result.ok && result.why === "no_venue") fail(1, `no venue ${venueId}`);

for (const row of result.unopened) {
  console.error(`blocked:export: not opened ${row.subjectKind} ${row.subjectId} (sealed with key ${row.keyId})`);
}
if (!result.ok) fail(1, `${result.unopened.length} sealed rows found and none opened with this key; no access was recorded`);

await new Promise<void>((resolve) => process.stdout.write(`${JSON.stringify(result.rows, null, 2)}\n`, () => resolve()));
console.error(
  `blocked:export: ${result.rows.length} rows opened for venue ${venueId}${result.rows.length > 0 ? ", access recorded" : ", nothing recorded"}`,
);
process.exit(0);
