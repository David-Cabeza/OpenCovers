// The search for a NUL reads the body once, as text (C61). Some routes take a body from anyone, so it neither parses the
// body nor writes any part of it again, whatever its shape. A key sends these, because it may send the largest.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { addKey } from "../src/lib/api-keys";

const NUL = JSON.stringify("\u0000");
const nested = (depth: number) => `${"[".repeat(depth)}${"]".repeat(depth)}`;
const fields = (n: number, value: string) => Array.from({ length: n }, (_, i) => `"k${i}":${value},`).join("");

beforeAll(async () => {
  await migrateDb();
  await addKey(db, "nul-cost-0123456789abcdefghijklmnop", "nul-cost", ["*"], "admin");
});
afterEach(() => vi.restoreAllMocks());

it.each([
  ["33 fields of 3800 nested lists", `{${fields(33, nested(3_800))}"z":${NUL}}`],
  ["24837 plain fields", `{${fields(24_837, "1")}"z":${NUL}}`],
  ["one text of 250 KB", `{"z":${JSON.stringify(`${"a".repeat(250_000)}\u0000`)}}`],
  ["a NUL 100,000 lists deep", `{"z":${"[".repeat(100_000)}${NUL}${"]".repeat(100_000)}}`],
])("refuses %s without parsing or writing it again", async (_name, body) => {
  expect(body.length).toBeLessThan(256 * 1024);
  const parse = vi.spyOn(JSON, "parse");
  const stringify = vi.spyOn(JSON, "stringify");
  const reply = await app.request("/v1/auth/keys", {
    method: "POST",
    headers: { "content-type": "application/json", apikey: "nul-cost-0123456789abcdefghijklmnop" },
    body,
  });
  const read = parse.mock.calls.reduce((sum, [text]) => sum + String(text).length, 0);
  const written = stringify.mock.results.reduce((sum, { value }) => sum + String(value).length, 0);
  vi.restoreAllMocks();
  expect(read).toBe(0);
  const answer = await reply.text();
  expect(written).toBe(answer.length);
  expect(JSON.parse(answer)).toEqual({ code: "invalid_request", message: "invalid_request", retryable: false });
  expect(reply.status).toBe(400);
});
