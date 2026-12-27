import { getCountries, getExampleNumber, type CountryCode } from "libphonenumber-js";
import examples from "libphonenumber-js/examples.mobile.json";
import { describe, expect, it } from "vitest";
import { digitRuns, normalizeContact, numbersOf, readWhere, venueCountry } from "../src/lib/contact";

describe("contact normalization", () => {
  it.each([
    ["eva@example.com", "eva@example.com"],
    ["  Eva@Example.COM \n", "eva@example.com"],
    ["eva.garcia+mesa@example.com", "eva.garcia+mesa@example.com"],
    ["E.V.A@Gmail.com", "e.v.a@gmail.com"],
    ["José@example.com", "josé@example.com"],
    ["JOSÉ@example.com", "josé@example.com"],
  ])("normalizes the email %j", (raw, expected) => {
    expect(normalizeContact(raw, "ES")).toEqual({ kind: "email", value: expected });
  });

  it.each(["@", "eva@", "@example.com", "eva @example.com", "eva@exa mple.com", "a@b@c"])(
    "rejects the malformed email %j",
    (raw) => {
      expect(normalizeContact(raw, "ES")).toBeNull();
    },
  );

  it.each([
    ["+34 600 123 456", "ES", "+34600123456"],
    ["+34600123456", null, "+34600123456"],
    ["600 123 456", "ES", "+34600123456"],
    ["600-12-34-56", "ES", "+34600123456"],
    ["0034 600 123 456", "ES", "+34600123456"],
    ["06 12 34 56 78", "FR", "+33612345678"],
    ["(415) 555-2671", "US", "+14155552671"],
    ["+1 415 555 2671", "ES", "+14155552671"],
  ])("normalizes the phone %j in %s", (raw, country, expected) => {
    expect(normalizeContact(raw, country as "ES" | "FR" | "US" | null)).toEqual({
      kind: "phone",
      value: expected,
    });
  });

  it.each([
    ["600 123 456", null],
    ["(415) 555-2671", "ES"],
    ["1234", "ES"],
    ["call me", "ES"],
    ["call me at 600123456", "ES"],
    ["", "ES"],
    ["   ", "ES"],
    ["+999 123", "ES"],
  ])("does not normalize %j in %s", (raw, country) => {
    expect(normalizeContact(raw, country as "ES" | null)).toBeNull();
  });

  it("uses the venue country, then the country of its time zone", () => {
    expect(venueCountry({ phoneCountry: "FR", timezone: "Europe/Madrid" })).toBe("FR");
    expect(venueCountry({ phoneCountry: null, timezone: "Europe/Madrid" })).toBe("ES");
    expect(venueCountry({ phoneCountry: null, timezone: "America/Mexico_City" })).toBe("MX");
    expect(venueCountry({ phoneCountry: null, timezone: "UTC" })).toBeNull();
  });
});

describe("numbersOf", () => {
  /** Mobile examples as the country writes them, and made-up numbers of every length, with and without area code. */
  const typedIn = (country: CountryCode) => [
    getExampleNumber(country, examples)?.formatNational() ?? "",
    ...[5, 6, 7, 8, 9, 10].flatMap((length) =>
      ["123456789", "234567892", "345678923", "456789234", "567892345", "678923456", "789234567", "892345678", "923456789", "148", "162", "153"].map(
        (start) => start.padEnd(length, "4681357924").slice(0, length),
      ),
    ),
  ];

  /** An eight-digit phone of these islands is stored as an Australian one, which nobody there dials like that. */
  const DIALLED_ONLY_THERE: CountryCode[] = ["CC", "CX"];

  it("has every way of typing a phone that some country accepts", () => {
    let read = 0;
    const missed = getCountries().flatMap((country) =>
      typedIn(country).flatMap((typed) => {
        const phone = normalizeContact(typed, country)?.value;
        if (!phone || DIALLED_ONLY_THERE.includes(country)) return [];
        read += 1;
        const runs = new Set(digitRuns(typed));
        return numbersOf(phone).some((number) => runs.has(number)) ? [] : [`${country} ${typed} ${phone}`];
      }),
    );
    expect(missed).toEqual([]);
    expect(read).toBeGreaterThan(1000);
  });

  it.each([
    ["+34612345678", ["612345678"]],
    ["+12125550123", ["2125550123"]],
    ["+12684641234", ["2684641234", "4641234"]],
    ["+5491123456789", ["1123456789", "91123456789", "111523456789", "112153456789", "112315456789"]],
  ])("of %s are %s", (phone, numbers) => {
    expect(numbersOf(phone)).toEqual(numbers);
  });
});

describe("readWhere", () => {
  it.each([
    ["612 34 56 78", "+33612345678", "+33612345678"],
    ["612 34 56 78", "+16123456789", null],
    ["(415) 555-0123", "+12125550123", "+14155550123"],
    ["011 15-2345-6789", "+5491123456789", "+5491123456789"],
  ])("%s, where %s is from, is %s", (text, phone, read) => {
    expect(readWhere(text, phone)).toBe(read);
  });
});
