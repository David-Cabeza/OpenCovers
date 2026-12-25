// One anonymous address with thousands of parameters must not cost more than reading it (C155). Asking `URLSearchParams`
// for each name in turn reads the whole address every time: 8,000 repeats of one name ended a process of 256 MB.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import app from "../src/app";

const SENT = 8_000;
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
  expect(await readings(query(SENT))).toBe(short);
});

it("refuses thousands of parameters in a process of 256 MB", async () => {
  const program = `
    const { default: app } = await import("./src/app.ts");
    const answers = [];
    for (const query of ${JSON.stringify([repeated(SENT), distinct(SENT)])}) answers.push((await app.request("${address("")}" + query)).status);
    console.log(JSON.stringify(answers));
    process.exit(0);
  `;
  const args = ["--max-old-space-size=256", "--import", "tsx", "--input-type=module", "--eval", program];
  const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: resolve(import.meta.dirname, "..") });
  expect(JSON.parse(stdout)).toEqual([400, 400]);
});
