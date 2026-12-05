// @vitest-environment node
import { describe, expect, it } from "vitest";
import config from "../vite.config";

/** Vite reads a key that starts with `^` as a pattern and any other key as a prefix. */
const proxied = (url: string) =>
  Object.keys(config.server!.proxy!).some((key) =>
    key.startsWith("^") ? new RegExp(key).test(url) : url.startsWith(key),
  );

describe("dev server proxy", () => {
  it.each(["/r", "/r?lang=es", "/r/waitlist", "/r/waitlist?lang=es"])("sends the guest page %s to the API", (url) => {
    expect(proxied(url)).toBe(true);
  });

  it.each(["/reservations", "/r/other", "/r/waitlisted"])("leaves %s to the staff app", (url) => {
    expect(proxied(url)).toBe(false);
  });
});
