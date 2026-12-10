// pnpm --filter @opencovers/api venue:export -- --venue VENUE_ID --reason "REFERENCE" > export.json
// The operator's export of everything a venue holds (ADR-0047): the same document as the route, from the same function,
// to standard output. It records `venue_exported` with a null actor, which is the operator. The reason goes only to the
// log line on standard error, with the venue id and the entry id. Exit 0 when the document is complete, 1 when the venue
// is unknown or the export was cut (the output is then not valid JSON), 2 on a usage error.
import { parseArgs } from "node:util";
import { startVenueExport } from "../lib/export";
import { db } from "./client";

const USAGE = 'usage: pnpm --filter @opencovers/api venue:export -- --venue VENUE_ID --reason "REFERENCE"';
const REASON_MAX = 500;

function fail(code: 1 | 2, message: string): never {
  console.error(`venue:export: ${message}`);
  if (code === 2) console.error(USAGE);
  process.exit(code);
}

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: { venue: { type: "string" }, reason: { type: "string" } },
    strict: true,
    allowPositionals: false,
  }).values;
} catch {
  fail(2, "unknown or malformed argument");
}

const venueId = parsed.venue?.trim();
const reason = parsed.reason?.trim();
if (!venueId) fail(2, "--venue is required");
if (!reason) fail(2, "--reason is required: the reference of the request this export answers");
if (reason.length > REASON_MAX) fail(2, `--reason is longer than ${REASON_MAX} characters`);

const started = await startVenueExport(db, venueId, null, {
  log: (line) => console.error(`venue:export: ${line} reason=${JSON.stringify(reason)}`),
});
if (!started.ok) fail(1, `no venue ${venueId}`);

const { run } = started;
// A time limit cut the export while a write waited on a reader that stopped: end the output so the loop ends too.
run.signal.addEventListener("abort", () => process.stdout.destroy());
const write = (text: string) =>
  new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    process.stdout.once("error", onError);
    process.stdout.write(text, () => {
      process.stdout.off("error", onError);
      resolve();
    });
  });

try {
  for await (const chunk of run.chunks) await write(chunk);
} catch {
  run.stop("error");
}
const outcome = await run.done;
process.exit(outcome.complete ? 0 : 1);
