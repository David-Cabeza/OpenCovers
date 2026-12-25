// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { selfServiceApi, type PublicReservation, type SelfServiceToken } from "../src/api";
import { ManagePage } from "../src/Manage";
import { CATALOGS, translator, type Locale } from "../src/messages";

afterEach(cleanup);

const booking: PublicReservation = {
  venue: { name: "Casa Test", locale: "en", phone: "+34 910 000 000" },
  date: "2030-06-01",
  time: "21:00",
  partySize: 2,
  maxPartySize: 4,
  status: "booked",
  version: 3,
  guest: { name: "Ana", contact: "a***@example.com" },
  commentary: "",
  consent: "unknown",
  changeableUntil: "2030-06-01T17:00:00.000Z",
  linkExpiresAt: "2030-06-03T23:00:00.000Z",
};

async function openChange(over: Partial<PublicReservation> = {}, locale: Locale = "en", refusal?: string) {
  const say = translator(locale);
  const user = userEvent.setup();
  const view = { ...booking, ...over };
  const sent: Record<string, unknown>[] = [];
  const api = selfServiceApi("t" as SelfServiceToken, async (_url, init) => {
    if (init.method !== "POST") return new Response(JSON.stringify(view));
    const { version, ...changes } = JSON.parse(String(init.body));
    sent.push(changes);
    if (refusal) return new Response(JSON.stringify({ code: refusal, message: refusal, retryable: false }), { status: 400 });
    return new Response(JSON.stringify({ ...view, ...changes, version: version + 1 }));
  });
  render(<ManagePage api={api} fixedLocale={locale} initialLocale={locale} newKey={() => "key"} />);
  await user.click(await screen.findByRole("button", { name: say("manage.edit") }));
  const party = screen.getByRole<HTMLInputElement>("spinbutton", { name: say("field.party") });
  return {
    user,
    party,
    sent,
    type: async (text: string) => {
      await user.clear(party);
      if (text) await user.type(party, text);
    },
    press: (name: "manage.save" | "manage.partyMore" | "manage.partyLess") => user.click(screen.getByRole("button", { name: say(name) })),
  };
}

const warning = () => screen.queryAllByRole("alert").map((alert) => alert.textContent).filter(Boolean).join(" ");

describe("a party the venue does not take online", () => {
  it("stays as typed, says the maximum and is not sent", async () => {
    const { party, type, press, sent } = await openChange();
    await type("12");
    expect(party.value).toBe("12");
    expect(warning()).toBe("The booking cannot be changed to that party size online. The maximum is 4. For any change, please call the venue: +34 910 000 000.");
    expect(party.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(party.getAttribute("aria-describedby")!)?.textContent).toBe(warning());
    await press("manage.save");
    expect(party.value).toBe("12");
    expect(document.activeElement).toBe(party);
    expect(sent).toEqual([]);

    await type("4");
    expect(warning()).toBe("");
    expect(party.hasAttribute("aria-invalid")).toBe(false);
    await press("manage.save");
    await waitFor(() => expect(sent).toEqual([{ partySize: 4 }]));
  });

  it.each(["0", "-3", "2.5"])("does not turn %j into another number", async (typed) => {
    const { party, type, press, sent } = await openChange();
    await type(typed);
    await press("manage.save");
    expect(party.value).toBe(typed);
    expect(warning()).toContain("The booking cannot be changed to that party size online.");
    expect(document.activeElement).toBe(party);
    expect(sent).toEqual([]);
  });

  it("says nothing while the box is empty, asks for a number on saving, and stops as soon as there is one", async () => {
    const { party, type, press, sent } = await openChange();
    await type("");
    expect(warning()).toBe("");
    await press("manage.save");
    expect(warning()).toBe("Enter the number of guests.");
    expect(party.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(party.getAttribute("aria-describedby")!)?.textContent).toBe(warning());
    expect(document.activeElement).toBe(party);
    expect(sent).toEqual([]);

    await type("3");
    expect(warning()).toBe("");
    expect(party.hasAttribute("aria-invalid")).toBe(false);
    await press("manage.save");
    await waitFor(() => expect(sent).toEqual([{ partySize: 3 }]));
  });

  it("does not leave the engine's refusal of one party next to another", async () => {
    const { party, type, press } = await openChange({}, "en", "party_size_too_large");
    await type("4");
    await press("manage.save");
    expect(warning()).toContain("The booking cannot be changed to that party size online.");
    await type("3");
    expect(party.value).toBe("3");
    expect(warning()).toBe("");
    await press("manage.save");
    expect(warning()).not.toBe("");
    await press("manage.partyLess");
    expect(warning()).toBe("");
  });

  it("steps with the buttons from what is typed, and not past the maximum", async () => {
    const { party, type, press } = await openChange();
    await press("manage.partyMore");
    await press("manage.partyMore");
    expect(party.value).toBe("4");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "One guest more" }).disabled).toBe(true);
    await type("6");
    await press("manage.partyLess");
    expect(party.value).toBe("5");
    expect(warning()).toContain("The maximum is 4.");
    await press("manage.partyLess");
    expect(warning()).toBe("");
  });

  it("keeps the size of a larger booking the venue took itself", async () => {
    const { party, type, press, sent } = await openChange({ partySize: 6 });
    expect(party.value).toBe("6");
    expect(warning()).toBe("");
    await type("5");
    expect(warning()).toContain("The maximum is 4.");
    await type("6");
    expect(warning()).toBe("");
    await press("manage.save");
    expect(warning()).toBe("You have not changed anything.");
    expect(sent).toEqual([]);
  });

  it.each(Object.keys(CATALOGS) as Locale[])("says so in %s", async (locale) => {
    const { party, type, press, sent } = await openChange({}, locale);
    await type("");
    await press("manage.save");
    expect(warning()).toBe(CATALOGS[locale]["manage.partyEmpty"]);
    await type("12");
    expect(party.value).toBe("12");
    expect(warning()).toMatch(/4.*910 000 000/);
    await press("manage.save");
    expect(sent).toEqual([]);
  });
});
