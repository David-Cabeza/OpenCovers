// The cost of the query check grows little with the length of the address (C155): a query over the limit or that is not
// UTF-8 is refused before it is split, and any other is read once, however many parameters it carries.
import { afterEach, expect, it, vi } from "vitest";
import app from "../src/app";

const MANY = 680;
const repeated = (n: number) => Array(n).fill("a").join("&");
const distinct = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`).join("&");
const address = (query: string) => `http://localhost/v1/venues/none/agenda?${query}`;

afterEach(() => vi.restoreAllMocks());

/** How many times the address was read from its start to refuse it. */
async function readings(query: string): Promise<number> {
  const methods = ["get", "getAll", "has", "keys", "values", "entries", "forEach", Symbol.iterator] as const;
  const spies = methods.map((method) => vi.spyOn(URLSearchParams.prototype, method as "get"));
  const reply = await app.request(address(query));
  const calls = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
  vi.restoreAllMocks();
  expect(reply.status).toBe(400);
  return calls;
}

it.each([
  ["one name repeated", repeated],
  ["distinct names", distinct],
])("reads an address with %s as many times when it is long as when it is short", async (_name, query) => {
  const short = await readings(query(2));
  expect(short).toBeGreaterThan(0);
  expect(await readings(query(MANY))).toBe(short);
});

it.each([
  ["is too long", "a".repeat(5_000)],
  ["is not UTF-8", "a=%FF"],
])("does not split a query that %s", async (_name, query) => {
  const split = vi.spyOn(URL.prototype, "searchParams", "get");
  expect((await app.request(address("a=1"))).status).toBe(400);
  expect(split).toHaveBeenCalled();
  split.mockClear();
  expect((await app.request(address(query))).status).toBe(400);
  expect(split).not.toHaveBeenCalled();
});
