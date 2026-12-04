import { describe, expect, it, vi } from "vitest";
import { sendEmail } from "../src/lib/mailer";
import { drainBlockedSends } from "./no-resend";

const RESEND = "https://api.resend.com/emails";

describe("no test reaches the mail provider", () => {
  it("starts without the instance's mail settings, whatever the shell holds", () => {
    expect(process.env.RESEND_API_KEY).toBe("");
    expect(process.env.RESEND_FROM_EMAIL).toBe("");
  });

  it("refuses a send with a key and records the attempt", async () => {
    await expect(sendEmail("re_test", "a@example.com", "b@example.com", "s", "t")).rejects.toThrow(/blocked/);
    expect(drainBlockedSends()).toEqual([RESEND]);
  });

  it("refuses the host however the request names it", async () => {
    await expect(fetch(new URL(RESEND))).rejects.toThrow(/blocked/);
    await expect(fetch(new Request("https://API.RESEND.COM/emails"))).rejects.toThrow(/blocked/);
    expect(drainBlockedSends()).toEqual([RESEND, RESEND]);
  });

  it("is back in place after a test takes its own stub away", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}"));
    expect((await fetch(RESEND)).status).toBe(200);
    vi.unstubAllGlobals();
    await expect(fetch(RESEND)).rejects.toThrow(/blocked/);
    expect(drainBlockedSends()).toEqual([RESEND]);
  });
});
