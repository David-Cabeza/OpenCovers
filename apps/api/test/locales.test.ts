import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COLOR_KEYS, LOCALES } from "../src/lib/online-booking";
import { SELF_SERVICE_TITLES } from "../src/lib/widget-page";

// The locales the API accepts, the `/r` titles and the widget's catalogs are one list (ADR-0017 stage 15).
describe("widget locales", () => {
  it("are the same set in the API, the /r titles and the widget catalogs", () => {
    const source = readFileSync(path.resolve(import.meta.dirname, "../../widget/src/messages.ts"), "utf8");
    const declared = /export const CATALOGS = \{([^}]*)\}/.exec(source)?.[1] ?? "";
    const catalogs = declared.split(",").map((s) => s.trim()).filter(Boolean);
    expect([...catalogs].sort()).toEqual([...LOCALES].sort());
    const embed = readFileSync(path.resolve(import.meta.dirname, "../../widget/public/embed.js"), "utf8");
    const langs = /var LANGS = \[([^\]]*)\]/.exec(embed)?.[1] ?? "";
    const embedded = langs.split(",").map((s) => s.trim().replace(/"/g, "")).filter(Boolean);
    expect([...embedded].sort()).toEqual([...LOCALES].sort());
    expect(Object.keys(SELF_SERVICE_TITLES).sort()).toEqual([...LOCALES].sort());
  });
});

// The staff app cannot import from the API (ADR-0050), so it keeps a copy.
describe("the staff app's copy of the online booking lists", () => {
  const source = readFileSync(path.resolve(import.meta.dirname, "../../web/src/lib/online-booking.ts"), "utf8");
  const list = (name: string) =>
    [...(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(source)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);

  it.each([["LOCALES", LOCALES], ["COLOR_KEYS", COLOR_KEYS]] as const)("%s matches the API", (name, expected) => {
    expect(list(name).sort()).toEqual([...expected].sort());
  });
});
