// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { selfServiceApi, type BookingFields, type PublicApi, type PublicConfig, type PublicReservation, type SelfServiceToken } from "../src/api";
import { todayLocal } from "../src/dates";
import { ManagePage } from "../src/Manage";
import { CATALOGS, translator, type Locale } from "../src/messages";
import { WaitlistJoin } from "../src/WaitlistJoin";

vi.mock("../src/pow", () => ({ solveInBackground: async () => "42" }));

afterEach(cleanup);

const t = translator("en");
const ending = "Most important: the wheelchair does not fit through the side door.";
const long = "a".repeat(700 - ending.length) + ending;
const fits = long.slice(200);

const config: PublicConfig = {
  venue: { name: "Casa Test", locale: "en", phone: null },
  minPartySize: 1,
  maxPartySize: 8,
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  leadTimeMinutes: 0,
  maxAdvanceDays: 20,
  askConsent: false,
  privacyNoticeUrl: "https://casa.example/privacy",
  waitlistEnabled: true,
  challenge: { nonce: "n", issuedAt: "2026-01-01T00:00:00Z", difficulty: 1, signature: "s" },
  linkResend: false,
};

const view: PublicReservation = {
  venue: { name: "Casa Test", locale: "en", phone: null },
  date: "2030-06-01",
  time: "21:00",
  partySize: 2,
  maxPartySize: 8,
  status: "booked",
  version: 3,
  guest: { name: "Ana", contact: "a***@example.com" },
  commentary: "",
  consent: "unknown",
  changeableUntil: "2030-06-01T17:00:00.000Z",
  linkExpiresAt: "2030-06-03T23:00:00.000Z",
};

async function openChange(locale: Locale = "en") {
  const say = translator(locale);
  const user = userEvent.setup();
  const sent: string[] = [];
  const api = selfServiceApi("t" as SelfServiceToken, async (_url, init) => {
    if (init.method !== "POST") return new Response(JSON.stringify(view));
    const { commentary } = JSON.parse(String(init.body));
    sent.push(commentary);
    return new Response(JSON.stringify({ ...view, commentary, version: 4 }));
  });
  render(<ManagePage api={api} fixedLocale={locale} initialLocale={locale} newKey={() => "key"} />);
  await user.click(await screen.findByRole("button", { name: say("manage.edit") }));
  const note = screen.getByRole<HTMLTextAreaElement>("textbox", { name: say("field.note") });
  const replace = async (text: string) => {
    await user.clear(note);
    await user.click(note);
    await user.paste(text);
  };
  return { user, note, replace, sent, save: () => user.click(screen.getByRole("button", { name: say("manage.save") })) };
}

const warning = () => screen.queryAllByRole("alert").find((alert) => alert.textContent !== "");

describe("a note longer than the engine takes", () => {
  it("is kept whole and not sent when changing a booking, and what is sent is what the box shows", async () => {
    const { note, replace, save, sent } = await openChange();
    await replace(long);
    expect(note.value).toBe(long);
    expect(warning()?.textContent).toBe("Too long. Shorten it to 500 characters or fewer.");
    expect(note.getAttribute("aria-invalid")).toBe("true");
    expect(note.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Too long. Shorten it to 500 characters or fewer.",
      "700 of 500 characters",
      t("field.noteHint"),
    ]);
    await save();
    expect(document.activeElement).toBe(note);
    expect(sent).toEqual([]);

    await replace(fits);
    expect(warning()).toBeUndefined();
    expect(note.hasAttribute("aria-invalid")).toBe(false);
    await save();
    await waitFor(() => expect(sent).toEqual([fits]));
  });

  it("is kept whole and not sent when booking", async () => {
    const user = userEvent.setup();
    const sent: BookingFields[] = [];
    const api = {
      config: async () => ({ ok: true, value: config }),
      days: async (from: string, _n: number, partySize: number) => ({
        ok: true,
        value: { from, partySize, days: [{ date: todayLocal(), status: "available", firstTime: "20:30" }] },
      }),
      availability: async () => ({ ok: true, value: { times: ["20:30"], reason: null } }),
      create: async (_key: string, fields: BookingFields) => {
        sent.push(fields);
        return { ok: false, failure: { kind: "network" } };
      },
    } as unknown as PublicApi;
    render(<App api={api} t={t} locale="en" />);
    await user.click(await screen.findByRole("radio", { name: "20:30" }));
    await user.click(screen.getByRole("button", { name: t("action.continue") }));
    await user.click(await screen.findByRole("button", { name: t("action.continue") }));
    await user.type(screen.getByRole("textbox", { name: t("field.name") }), "Ana");
    await user.type(screen.getByRole("textbox", { name: t("field.contact") }), "ana@example.com");
    const note = screen.getByRole<HTMLTextAreaElement>("textbox", { name: t("field.note") });
    await user.click(note);
    await user.paste(long);
    await user.click(screen.getByRole("button", { name: t("action.book") }));
    expect(note.value).toBe(long);
    expect(warning()?.textContent).toBe("Too long. Shorten it to 500 characters or fewer.");
    expect(document.activeElement).toBe(note);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: t("action.book") }).disabled).toBe(false);
    expect(sent).toEqual([]);

    await user.clear(note);
    await user.paste(fits);
    await user.click(screen.getByRole("button", { name: t("action.book") }));
    await waitFor(() => expect(sent.map((fields) => fields.commentary)).toEqual([fits]), { timeout: 5_000 });
  });

  it("counts as the engine does: after trimming, and an emoji as two", async () => {
    const { replace } = await openChange();
    await replace(`  ${"a".repeat(500)}\n\n`);
    expect(warning()).toBeUndefined();
    await replace(`${"a".repeat(499)}🥜`);
    expect(warning()).toBeDefined();
  });

  it.each(Object.keys(CATALOGS) as Locale[])("says so in %s, with the count and the limit", async (locale) => {
    const { note, replace, save, sent } = await openChange(locale);
    await replace(long);
    expect(note.value).toBe(long);
    expect(warning()?.textContent).toMatch(/500/);
    expect(screen.getByText(/700.*500/)).toBeTruthy();
    await save();
    expect(sent).toEqual([]);
  });
});

describe("a name or an email longer than the engine takes", () => {
  it("is kept whole and not sent on the waitlist", async () => {
    const user = userEvent.setup();
    const joinWaitlist = vi.fn();
    render(
      <WaitlistJoin
        api={{ joinWaitlist } as unknown as PublicApi}
        t={t}
        locale="en"
        config={config}
        date={todayLocal()}
        party={2}
        takeTicket={async () => ({ challenge: config.challenge, solution: "42" })}
        tries={0}
        newKey={() => "key"}
        onBack={() => {}}
        onJoined={() => {}}
      />,
    );
    const name = screen.getByRole<HTMLInputElement>("textbox", { name: t("field.name") });
    const email = screen.getByRole<HTMLInputElement>("textbox", { name: t("waitlist.email") });
    const longName = "n".repeat(120);
    const longEmail = `${"e".repeat(240)}@example.com.es`;
    await user.click(name);
    await user.paste(longName);
    await user.click(email);
    await user.paste(longEmail);
    await user.click(screen.getByRole("button", { name: t("waitlist.submit") }));
    expect(name.value).toBe(longName);
    expect(email.value).toBe(longEmail);
    expect(screen.getByText("Too long. Shorten it to 100 characters or fewer.")).toBeTruthy();
    expect(screen.getByText("Too long. Shorten it to 254 characters or fewer.")).toBeTruthy();
    expect(screen.queryByText(t("validate.email"))).toBeNull();
    expect(document.activeElement).toBe(name);
    expect(joinWaitlist).not.toHaveBeenCalled();
  });
});
