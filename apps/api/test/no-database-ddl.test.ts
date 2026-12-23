// A test that needs an older schema resets its worker's database (test/upgrade-helpers.ts). A database of its own has a
// name every session on the server shares, and dropping it waits for a checkpoint of the whole server.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("only the global setup creates or drops databases", () => {
  const dir = new URL(".", import.meta.url);
  const offenders = readdirSync(dir)
    .filter((file) => file.endsWith(".ts") && file !== "global-setup.ts")
    .filter((file) => /\b(CREATE|DROP)\s+DATABASE\b/.test(readFileSync(new URL(file, dir), "utf8")));
  expect(offenders).toEqual([]);
});
