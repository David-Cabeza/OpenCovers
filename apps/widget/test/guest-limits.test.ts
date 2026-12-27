import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { publicApi, selfServiceApi, type Fetch, type SelfServiceToken } from "../src/api";
import { checkDetails, checkWaitlist, CONTACT_MAX, emailError, NAME_MAX, NOTE_MAX } from "../src/validate";

const contract = readFileSync(path.resolve(import.meta.dirname, "../../../docs/contract/openapi.yaml"), "utf8");

/** The `maxLength` of each `field` in one schema of the contract, or in one of its paths. */
function limits(block: string, field: string): number[] {
  const from = contract.indexOf(`\n${block}:\n`) + 1;
  const indent = /^ */.exec(block)![0];
  const next = contract.slice(from + block.length + 2).search(new RegExp(`^${indent}\\S`, "m"));
  const text = contract.slice(from, from + block.length + 2 + next);
  return [...text.matchAll(new RegExp(`\\b${field}:(?: \\{[^}]*?|\\n(?: +\\w+: [^\\n]*\\n)*? +)maxLength: (\\d+)`, "g"))].map((m) => Number(m[1]));
}

describe("the limits the page checks", () => {
  it("are the ones of the contract, which the engine enforces", () => {
    for (const schema of ["PublicReservationCreate", "PublicWaitlistJoin"]) {
      expect(limits(`    ${schema}`, "contact"), schema).toEqual([CONTACT_MAX]);
      expect(limits(`    ${schema}`, "name"), schema).toEqual([NAME_MAX]);
    }
    expect(limits("  /public/{bookingKey}/self-service/resend", "email")).toEqual([CONTACT_MAX]);
    expect(/\n {4}Commentary:\n[^]*?maxLength: (\d+)/.exec(contract)?.[1]).toBe(String(NOTE_MAX));
  });

  it("say that an email is too long, and only from the first character over the limit", () => {
    const email = (length: number) => "n".repeat(length - "@example.com".length) + "@example.com";
    for (const check of [
      (value: string) => emailError(value),
      (value: string) => checkDetails("Ana", value).contact,
      (value: string) => checkWaitlist("Ana", value, "", "").email,
    ]) {
      expect(check(email(CONTACT_MAX))).toBeUndefined();
      expect(check(`  ${email(CONTACT_MAX)} `)).toBeUndefined();
      expect(check(email(CONTACT_MAX + 1))).toBe("validate.tooLong");
    }
  });
});

describe("a NUL in what the guest writes", () => {
  it("is not sent: nobody sees it and the engine refuses it", async () => {
    const sent: string[] = [];
    const fetcher: Fetch = async (_url, init) => {
      sent.push(String(init.body));
      return new Response("{}");
    };
    const api = publicApi("pk", fetcher);
    const challenge = { nonce: "n", issuedAt: "", difficulty: 0, signature: "s" };
    const who = { date: "2030-06-01", partySize: 2, name: "A\0na", honeypot: "" };
    await api.create("k", { ...who, time: "21:00", contact: "ana\0@example.com", commentary: "Mesa\0 junto a \\u0000" }, challenge, "1");
    await api.joinWaitlist("k", { ...who, email: "ana\0@example.com", window: null }, challenge, "1");
    await api.resendLink("ana\0@example.com");
    await selfServiceApi("t" as SelfServiceToken, fetcher).modify("k", 1, { commentary: "Mesa\0" });
    const [created, joined, resent, modified] = sent.map((body) => JSON.parse(body));
    expect(created).toMatchObject({ guest: { name: "Ana", contact: "ana@example.com" }, commentary: "Mesa junto a \\u0000" });
    expect(joined).toMatchObject({ guest: { name: "Ana", contact: "ana@example.com" } });
    expect(resent).toEqual({ email: "ana@example.com" });
    expect(modified).toEqual({ version: 1, commentary: "Mesa" });
  });
});
