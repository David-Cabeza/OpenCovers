// The proxy sends a write again, when its connection is cut, only on the "resent" routes of scripts/write-routes.json
// (ADR-0057). This holds that list to the app; scripts/check-proxy-restart.test.mjs holds the proxy to the list.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import app from "../src/app";

const { resent, sentOnce } = JSON.parse(
  readFileSync(new URL("../../../scripts/write-routes.json", import.meta.url), "utf8"),
) as { resent: string[]; sentOnce: string[] };

/** These read the key, and a repeat of it still does something again, so they are sent once. */
const READS_THE_KEY_BUT_REPEATS = [
  // Every call mints a link and mails it, a repeat of the key included.
  "POST /v1/venues/:venueId/reservations/:id/self-service-link",
];

const writes = app.routes.filter((route) => !["GET", "HEAD", "OPTIONS"].includes(route.method));
const named = (route: (typeof writes)[number]) => `${route.method} ${route.path}`;
const readsKey = new Set(
  writes.filter((route) => route.handler.toString().includes('header("Idempotency-Key")')).map(named),
);

describe("the write routes the proxy may send twice", () => {
  it("lists every write route once, as resent or as sent once", () => {
    // A new route fails here until it is listed. It belongs in "resent" only if a second send with the same key
    // writes nothing; the Caddy rule of the compose files then has to name it too.
    expect([...resent, ...sentOnce].sort()).toEqual([...new Set(writes.map(named))].sort());
  });

  it("resends no route whose handler does not read the Idempotency-Key", () => {
    expect(resent.filter((route) => !readsKey.has(route))).toEqual([]);
  });

  it("resends every route that reads the key, but for the ones a repeat changes", () => {
    // `ALL` entries are middleware: one reads the key to refuse the public prefix.
    const unlisted = sentOnce.filter((route) => !route.startsWith("ALL ") && readsKey.has(route));
    expect(unlisted).toEqual(READS_THE_KEY_BUT_REPEATS);
  });
});
