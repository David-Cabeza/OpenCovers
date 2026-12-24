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
    const unconfirmed = `The write may or may not have happened.\nNext: Wait a few seconds and repeat the same call with idempotencyKey "${KEY}".`;
    expect(await textOf(html(502), WRITE)).toContain(`No usable answer (HTTP 502): unknown_outcome (retryable) (retry after 5 s). ${unconfirmed}`);
    expect(await textOf(lost, WRITE)).toContain(`No usable answer: unknown_outcome (retryable). ${unconfirmed}`);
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

  it("says what to do with a write that takes no key", async () => {
    const text = await textOf(lost, { method: "PUT", body: {} });
    expect(text).toContain("unknown_outcome");
    expect(text).toContain("read venue.getConfig");
    expect(text).toContain("reservation.erasure is safe to send again");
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
