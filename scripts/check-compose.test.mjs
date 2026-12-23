// What the development compose file must hold. Run with `pnpm test:scripts`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The development database has a password that anyone can read in this file.
test("the development and test databases are published on the loopback interface only", () => {
  const compose = readFileSync(resolve(import.meta.dirname, "..", "compose.yaml"), "utf8");
  const ports = [...compose.matchAll(/^      - "([^"]*:5432)"$/gm)].map((m) => m[1]);
  assert.deepEqual(ports, ["127.0.0.1:5432:5432", "127.0.0.1:5433:5432"]);
});
