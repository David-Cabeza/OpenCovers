// @vitest-environment jsdom
// C98: the widget offers the starts after midnight of the chosen day and books them on their own date.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App";
import type { BookingFields, PublicApi, PublicAvailability, PublicConfig, PublicDay } from "../src/api";
import { addDays, formatDate, formatWeekdayShort, todayLocal } from "../src/dates";
import { CATALOGS, translator } from "../src/messages";

afterEach(cleanup);

const t = translator("en");
const today = todayLocal();
const tomorrow = addDays(today, 1);

const config: PublicConfig = {
  venue: { name: "Casa Test", locale: "en", phone: null },
  minPartySize: 1,
  maxPartySize: 8,
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  leadTimeMinutes: 0,
  maxAdvanceDays: 20,
  askConsent: false,
  challenge: { nonce: "n", issuedAt: "2026-01-01T00:00:00Z", difficulty: 1, signature: "s" },
  linkResend: false,
  waitlistEnabled: true,
};

type Answer = Omit<PublicAvailability, "reason">;

/** `today` answers as given, with the matching `/days` entry. */
function setup(answer: Answer, first: Partial<PublicDay> = {}, { books = false } = {}) {
  const created: BookingFields[] = [];
  const api = {
    config: async () => ({ ok: true as const, value: config }),
    days: async (from: string, days: number, party: number) => ({
      ok: true as const,
      value: {
        from,
        partySize: party,
        days: Array.from({ length: days }, (_, i): PublicDay => {
          const date = addDays(from, i);
          const base: PublicDay = { date, status: "available", firstTime: "23:30" };
          return date === today ? { ...base, ...first } : base;
        }),
      },
    }),
    availability: async (date: string) => ({
      ok: true as const,
      value: date === today ? { ...answer, reason: null } : { times: ["23:30"], reason: null },
    }),
    create: async (_key: string, fields: BookingFields) => {
      created.push(fields);
      if (books) {
        const reservation = { date: fields.date, time: fields.time, partySize: fields.partySize, guest: { name: "Ana", contact: "a***@example.com" } };
        return { ok: true as const, value: { reservation, selfServiceToken: null } };
      }
      return { ok: false as const, failure: { kind: "error" as const, code: "invalid_request", retryable: false } };
    },
  } as unknown as PublicApi;
  render(<App api={api} t={t} locale="en" />);
  return { created };
}

const night: Answer = { times: ["00:00", "23:30"], afterMidnight: { date: tomorrow, times: ["00:00", "00:30"] } };
const nextDay = (time: string) => t("times.nextDay", { time });
const radio = (name: string) => screen.findByRole("radio", { name });

async function fillAndBook(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: t("action.continue") }));
  await user.type(await screen.findByLabelText(t("field.name")), "Ana");
  await user.type(screen.getByLabelText(t("field.contact")), "ana@example.com");
  await user.click(screen.getByRole("button", { name: t("action.book") }));
}

describe("times after midnight in the widget", () => {
  it("lists them last, marked +1, named as the next day, with their date written below", async () => {
    setup(night);
    const late = (await radio(nextDay("00:30"))) as HTMLInputElement;
    const names = (screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.getAttribute("aria-label") ?? r.value);
    expect(names.slice(-2)).toEqual([nextDay("00:00"), nextDay("00:30")]);
    expect(late.parentElement!.textContent).toBe("00:30+1");
    expect(screen.getByText(t("times.nextDayNote", { date: formatDate(tomorrow, "en") }))).toBeTruthy();
  });

  it("writes no note when no time is after midnight", async () => {
    setup({ times: ["23:30"] });
    await radio("23:30");
    expect(screen.queryByText(/\+1/)).toBeNull();
  });

  it("books it on the next date, and shows that date and the night it belongs to", async () => {
    const user = userEvent.setup();
    const { created } = setup(night);
    await user.click(await radio(nextDay("00:00")));
    await user.click(screen.getByRole("button", { name: t("action.continue") }));
    await screen.findByRole("heading", { name: t("step.summary") });
    // Under the date, which is the line that surprises: not the day the guest chose.
    const dateRow = screen.getByText(formatDate(tomorrow, "en")).closest("li")!;
    expect(within(dateRow).getByText(t("summary.nightOf", { date: formatDate(today, "en") }))).toBeTruthy();
    await fillAndBook(user);
    await waitFor(() => expect(created).toHaveLength(1), { timeout: 8000 });
    expect(created[0]).toMatchObject({ date: tomorrow, time: "00:00" });
  }, 20000);

  it("says on the confirmation which night it is, and only for a time after midnight", async () => {
    const user = userEvent.setup();
    const nightOf = t("summary.nightOf", { date: formatDate(today, "en") });
    for (const [name, after] of [[nextDay("00:00"), true], ["23:30", false]] as const) {
      setup(night, {}, { books: true });
      await user.click(await radio(name));
      await user.click(screen.getByRole("button", { name: t("action.continue") }));
      await fillAndBook(user);
      await screen.findByRole("heading", { name: t("done.title") }, { timeout: 8000 });
      expect(screen.queryByText(nightOf) !== null).toBe(after);
      cleanup();
    }
  }, 30000);

  it("keeps the same clock time of the chosen day apart from the next day's", async () => {
    const user = userEvent.setup();
    const { created } = setup(night);
    const own = (await radio("00:00")) as HTMLInputElement;
    await user.click(await radio(nextDay("00:00")));
    expect(own.checked).toBe(false);
    await user.click(own);
    await user.click(screen.getByRole("button", { name: t("action.continue") }));
    expect(screen.queryByText(t("summary.nightOf", { date: formatDate(today, "en") }))).toBeNull();
    await fillAndBook(user);
    await waitFor(() => expect(created).toHaveLength(1), { timeout: 8000 });
    expect(created[0]).toMatchObject({ date: today, time: "00:00" });
  }, 20000);

  it("names the zones of a next-day time", async () => {
    setup({
      times: [],
      slots: [],
      afterMidnight: { date: tomorrow, times: ["00:30"], slots: [{ time: "00:30", zones: ["Sala"] }] },
    });
    expect(await radio(t("times.withZones", { time: nextDay("00:30"), zones: "Sala" }))).toBeTruthy();
  });

  it("treats a day free only after midnight as available: no waitlist, no next free day", async () => {
    for (const status of ["full", "closed"] as const) {
      setup(
        { times: [], afterMidnight: { date: tomorrow, times: ["00:30"] } },
        { status, firstTime: null, afterMidnight: { date: tomorrow, firstTime: "00:30" } },
      );
      expect(await radio(nextDay("00:30"))).toBeTruthy();
      const group = screen.getByRole("group", { name: t("strip.label") });
      const chip = within(group).getByRole("button", {
        name: `${formatWeekdayShort(today, "en")} ${Number(today.slice(8))}, ${t("strip.dayAvailable", { date: formatDate(today, "en") })}`,
      });
      expect(chip.getAttribute("aria-pressed")).toBe("true");
      expect(screen.queryByRole("button", { name: t("waitlist.join") })).toBeNull();
      expect(screen.queryByRole("button", { name: t("strip.nextFree") })).toBeNull();
      cleanup();
    }
  });

  it("has the three texts in the seven languages", () => {
    expect(Object.keys(CATALOGS)).toHaveLength(7);
    for (const catalog of Object.values(CATALOGS)) {
      expect(catalog["times.nextDay"]).toContain("{time}");
      expect(catalog["times.nextDayNote"]).toMatch(/^\+1.*\{date\}/);
      expect(catalog["summary.nightOf"]).toContain("{date}");
    }
  });
});
