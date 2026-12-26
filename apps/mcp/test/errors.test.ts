// The answers a real API cannot be made to give on demand. The ones it can are in apps/api/test/mcp-errors.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoAnswer, request, type RequestOptions } from "../src/client.js";
import { fail } from "../src/fail.js";

const KEY = "3f2b8c1e-7a4d-4e9b-9c1a-2b3c4d5e6f70";
const WRITE: RequestOptions = { method: "POST", idempotencyKey: KEY, body: { guest: { contact: "ana@example.com" } } };

async function textOf(answer: () => Promise<Response>, options: RequestOptions = {}) {
  vi.stubGlobal("fetch", answer);
  const error = await request("/x", options).then(
    () => expect.unreachable("the call succeeded"),
    (err: unknown) => err,
  );
  return fail(error).content[0]!.text;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => async () =>
  new Response(JSON.stringify(body), { status, headers });

const lost = async () => {
  throw new TypeError("fetch failed: ana@example.com");
};

afterEach(() => vi.unstubAllGlobals());

describe("a refusal of the API (C143)", () => {
  it("says of each field whether it is missing or wrong, and never a value", async () => {
    const fields = [
      { path: "partySize", problem: "missing" },
      { path: "date", problem: "invalid", value: "ana@example.com" },
    ];
    const text = await textOf(json(400, { code: "invalid_request", retryable: false, message: "ana@example.com", details: { fields } }), WRITE);
    expect(text).toContain("(fields: partySize missing, date invalid)\nNext: ");
    expect(text).not.toContain("ana@");
  });

  it("says how long to wait after a 429, and under which key to send again", async () => {
    const text = await textOf(json(429, { code: "rate_limited", retryable: true }, { "Retry-After": "37" }), WRITE);
    expect(text).toBe(
      `API error 429: rate_limited (retryable) (retry after 37 s)\nNext: Nothing was written. Wait 37 seconds and then repeat the same call with idempotencyKey "${KEY}".`,
    );
  });

  it("gives no wait it was not told in seconds", async () => {
    const text = await textOf(json(429, { code: "rate_limited", retryable: true }, { "Retry-After": "Fri, 1 Jan 2027 00:00:00 GMT" }));
    expect(text).toBe("API error 429: rate_limited (retryable)\nNext: Nothing was written. Wait a minute and then send the same call again.");
  });

  it.each(["table_required", "table_occupied", "slot_taken", "no_suitable_table"])(
    "leaves joining tables of two zones to a person when %s sends the assistant for tables (C127)",
    async (code) => {
      expect(await textOf(json(409, { code, retryable: false }), WRITE)).toContain(
        "If only tables of two zones together seat the party, tell the person and join them only if they ask for it.",
      );
    },
  );

  it("does not repeat a key it did not generate", async () => {
    const text = await textOf(json(503, { code: "venue_busy", retryable: true }), { ...WRITE, idempotencyKey: "ana@example.com" });
    expect(text).toContain("with the same idempotencyKey you sent");
    expect(text).not.toContain("ana@");
  });

  it("treats an unknown code that may have written as unconfirmed, and any other as one not to resend", async () => {
    for (const [status, retryable] of [[500, false], [409, true]] as const) {
      expect(await textOf(json(status, { code: "brand_new_code", retryable }), WRITE)).toContain(
        `\nNext: Wait a few seconds and repeat the same call with idempotencyKey "${KEY}". Do not send it as a new call.`,
      );
    }
    expect(await textOf(json(409, { code: "brand_new_code", retryable: false }), WRITE)).toBe(
      "API error 409: brand_new_code (not retryable)\nNext: This version of the tools has no advice for this code. Do not send the call again with other values. Read the current state and tell the person the code.",
    );
    expect(await textOf(json(409, { code: "constructor" }), WRITE)).toContain("no advice for this code");
  });
});

describe("no usable answer (C143)", () => {
  const html = (status: number) => async () => new Response("<html>ana@example.com</html>", { status, headers: { "Retry-After": "5" } });

  it("names the key to repeat a write with, and shows nothing of what came back", async () => {
    const unconfirmed = (wait: string) => `The write may or may not have happened.\nNext: Wait ${wait} and repeat the same call with idempotencyKey "${KEY}".`;
    expect(await textOf(html(502), WRITE)).toContain(`No usable answer (HTTP 502): unknown_outcome (retryable) (retry after 5 s). ${unconfirmed("5 seconds")}`);
    expect(await textOf(lost, WRITE)).toContain(`No usable answer: unknown_outcome (retryable). ${unconfirmed("a few seconds")}`);
    for (const answer of [html(200), html(502), json(502, { message: "ana@example.com" }), json(400, { code: "ana@example.com" })]) {
      const text = await textOf(answer, WRITE);
      expect(text).toContain("unknown_outcome");
      expect(text).not.toContain("ana@");
    }
  });

  it("calls a read transient", async () => {
    expect(await textOf(lost)).toBe(
      "No usable answer: transient (retryable).\nNext: Wait a few seconds and send the same call again. If it fails again, tell the person.",
    );
  });

  it("stops waiting on its own, so that the key reaches the agent before its client gives up", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const answer = vi.fn<typeof fetch>(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    vi.stubGlobal("fetch", answer);
    await expect(request("/x", WRITE)).rejects.toBeInstanceOf(NoAnswer);
    expect(timeout).toHaveBeenCalledWith(45_000);
    expect(answer.mock.calls[0]![1]!.signal).toBe(timeout.mock.results[0]!.value);
    timeout.mockRestore();
  });

  it("sends nothing with a key no header can carry, and does not repeat it", async () => {
    const answer = vi.fn(lost);
    const text = await textOf(answer, { ...WRITE, idempotencyKey: "ana@example.com\nx" });
    expect(text).toContain("Nothing was sent.\nNext: ");
    expect(text).not.toContain("ana@");
    expect(answer).not.toHaveBeenCalled();
  });
});

// Word for word: each sentence here keeps a lost answer from undoing what a person did, or erasing what came later.
const READ_CONFIG =
  "Read venue.getConfig before you send it again. If it shows your change, it is done. If it does not, someone may have changed it since: tell the person what it reads now, and send your change only if they still want it.";
const READ_BOOKINGS =
  "Read reservation.search for the days of their bookings before you send it again: a booking with empty guest fields is erased. Send the same call again only if you sent a guest record id and guest.guestId still shows it. Never with a principal or a contact: a second call also erases what was booked since. Otherwise tell the person what the reads show and let them decide.";

describe.each([
  ["venue.setConfig", { method: "PUT", keyless: "venue.setConfig", body: {} }, READ_CONFIG],
  ["reservation.erasure", { method: "POST", keyless: "reservation.erasure", body: {} }, READ_BOOKINGS],
] as const)("%s takes no key, so it is read before it is sent again (C143)", (_, options, read) => {
  it("after a lost answer or a failure of the API", async () => {
    expect(await textOf(lost, options)).toBe(
      `No usable answer: unknown_outcome (retryable). The write may or may not have happened.\nNext: ${read}`,
    );
    for (const code of ["transient", "unknown_outcome", "idempotency_in_flight"]) {
      expect(await textOf(json(500, { code, retryable: true }), options)).toBe(`API error 500: ${code} (retryable)\nNext: ${read}`);
    }
  });

  it("after a refusal that wrote nothing", async () => {
    const wrote = "Nothing was written.";
    expect(await textOf(json(503, { code: "venue_busy", retryable: true }), options)).toContain(`\nNext: ${wrote} Wait a few seconds. ${read}`);
    expect(await textOf(json(429, { code: "rate_limited", retryable: true }, { "Retry-After": "9" }), options)).toContain(
      `\nNext: ${wrote} Wait 9 seconds. ${read}`,
    );
    expect(await textOf(json(400, { code: "invalid_request", retryable: false }), options)).toContain(`\nNext: ${wrote} Correct the arguments. ${read}`);
    expect(await textOf(json(409, { code: "brand_new_code", retryable: false }), options)).toContain(`\nNext: ${read}`);
  });

  it("after nothing was sent", async () => {
    vi.stubGlobal("fetch", lost);
    const headers = vi.spyOn(globalThis, "Headers").mockImplementationOnce(() => {
      throw new TypeError("invalid header value");
    });
    await expect(request("/x", options)).rejects.toThrow(/Nothing was sent\.\nNext: tell the person the API key is wrong\.$/);
    headers.mockRestore();
  });
});
