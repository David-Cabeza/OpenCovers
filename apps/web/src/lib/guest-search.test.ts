import { describe, expect, it } from "vitest";
import { guestSearch } from "./guest-search";

describe("guestSearch", () => {
  it.each(["", "   "])("asks for everyone for %j", (text) => {
    expect(guestSearch(text)).toEqual({});
  });

  it.each([
    ["ana@example.com", "ana@example.com"],
    ["  ANA@Example.com ", "ANA@Example.com"],
    ["ana@", "ana@"],
    ["+34 600 123 456", "+34 600 123 456"],
    ["600123456", "600123456"],
    ["(+34) 600-12-34-56", "(+34) 600-12-34-56"],
    ["600.123.456", "600.123.456"],
  ])("reads %j as an email or phone", (text, contact) => {
    expect(guestSearch(text)).toEqual({ contact });
  });

  it.each([
    ["Ana", "Ana"],
    [" Ana López ", "Ana López"],
    ["Mesa 600123456", "Mesa 600123456"],
    ["12", "12"],
    ["+34", "+34"],
  ])("reads %j as the beginning of a name", (text, name) => {
    expect(guestSearch(text)).toEqual({ name });
  });
});
