// @vitest-environment jsdom
// C104: the widget's today is the venue's current night from the config, not the browser's calendar date.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App";
import type { BookingFields, PublicApi, PublicAvailability, PublicConfig, PublicDay } from "../src/api";
import { addDays, formatDate, formatWeekdayShort, todayLocal } from "../src/dates";
import { translator } from "../src/messages";

afterEach(cleanup);

const t = translator("en");
const browserToday = todayLocal();
// What the engine says at 00:30: tonight is still the calendar yesterday.
const night = addDays(browserToday, -1);
const d = (n: number) => addDays(night, n);

const config: PublicConfig = {
  venue: { name: "Casa Test", locale: "en", phone: null },
  minPartySize: 1,
  maxPartySize: 8,
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  leadTimeMinutes: 0,
  maxAdvanceDays: 20,
  askConsent: false,
  currentNight: night,
  challenge: { nonce: "n", issuedAt: "2026-01-01T00:00:00Z", difficulty: 1, signature: "s" },
  linkResend: false,
};

interface Setup {
  over?: Partial<PublicConfig>;
  daysFail?: boolean;
  day?: (date: string) => Partial<PublicDay>;
  availability?: (date: string) => PublicAvailability;
}

function setup(options: Setup = {}) {
  const engine = { config: { ...config, ...options.over } };
  const dayCalls: string[] = [];
  const asked: string[] = [];
  const created: BookingFields[] = [];
  const api = {
    config: async () => ({ ok: true as const, value: engine.config }),
    days: async (from: string, days: number, party: number) => {
      dayCalls.push(from);
      if (options.daysFail) return { ok: false as const, failure: { kind: "error" as const, code: "rate_limited", retryable: true } };
      const list = Array.from({ length: days }, (_, i): PublicDay => {
        const date = addDays(from, i);
        return { date, status: "available", firstTime: "20:00", ...options.day?.(date) };
      });
      return { ok: true as const, value: { from, partySize: party, days: list } };
    },
    availability: async (date: string) => {
      asked.push(date);
      return { ok: true as const, value: options.availability?.(date) ?? { times: ["20:00"], reason: null } };
    },
    create: async (_key: string, fields: BookingFields) => {
      created.push(fields);
      const reservation = { date: fields.date, time: fields.time, partySize: fields.partySize, guest: { name: "Ana", contact: "a***@example.com" } };
      return { ok: true as const, value: { reservation, selfServiceToken: null } };
    },
  } as unknown as PublicApi;
  render(<App api={api} t={t} locale="en" />);
  return { engine, dayCalls, asked, created };
}

const dateInput = () => screen.getByLabelText(t("field.date")) as HTMLInputElement;
const radio = (name: string) => screen.findByRole("radio", { name });
const chip = (date: string) =>
  screen.queryByRole("button", {
    name: `${formatWeekdayShort(date, "en")} ${Number(date.slice(8))}, ${t("strip.dayAvailable", { date: formatDate(date, "en") })}`,
  });
const prev = () => screen.getByRole("button", { name: t("strip.prev") }) as HTMLButtonElement;

describe("the widget's today is the venue's current night", () => {
  it("starts the date field and the strip on it, and counts the horizon from it", async () => {
    const { dayCalls, asked } = setup();
    await radio("20:00");
    expect(dateInput().min).toBe(night);
    expect(dateInput().max).toBe(d(20));
    expect(dateInput().value).toBe(night);
    expect(dayCalls).toEqual([night]);
    expect(asked).toEqual([night]);
    expect(prev().disabled).toBe(true);
  });

  it("follows a venue that is already a day ahead of the browser", async () => {
    const ahead = addDays(browserToday, 1);
    const { dayCalls } = setup({ over: { currentNight: ahead } });
    await radio("20:00");
    expect(dateInput().min).toBe(ahead);
    expect(dateInput().value).toBe(ahead);
    expect(dayCalls).toEqual([ahead]);
  });

  it("is the default date when the days route fails", async () => {
    setup({ daysFail: true });
    await radio("20:00");
    expect(dateInput().value).toBe(night);
  });

  it("falls back to the browser's today for an engine that does not send it", async () => {
    const { dayCalls } = setup({ over: { currentNight: undefined } });
    await radio("20:00");
    expect(dateInput().min).toBe(browserToday);
    expect(dateInput().max).toBe(addDays(browserToday, 20));
    expect(dayCalls).toEqual([browserToday]);
  });

  it("offers and books the times after midnight of an answer that also says past_date", async () => {
    const user = userEvent.setup();
    const { created } = setup({
      day: (date) =>
        date === night ? { status: "outside_window", firstTime: null, afterMidnight: { date: d(1), firstTime: "05:30" } } : {},
      availability: () => ({ times: [], reason: "past_date", afterMidnight: { date: d(1), times: ["05:30"] } }),
    });
    await user.click(await radio(t("times.nextDay", { time: "05:30" })));
    expect(screen.queryByText(t("times.pastDate"))).toBeNull();
    expect(chip(night)?.getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: t("action.continue") }));
    await screen.findByRole("heading", { name: t("step.summary") });
    const dateRow = screen.getByText(formatDate(d(1), "en")).closest("li")!;
    expect(within(dateRow).getByText(t("summary.nightOf", { date: formatDate(night, "en") }))).toBeTruthy();
    await user.click(screen.getByRole("button", { name: t("action.continue") }));
    await user.type(await screen.findByLabelText(t("field.name")), "Ana");
    await user.type(screen.getByLabelText(t("field.contact")), "ana@example.com");
    await user.click(screen.getByRole("button", { name: t("action.book") }));
    await screen.findByRole("heading", { name: t("done.title") }, { timeout: 8000 });
    expect(created[0]).toMatchObject({ date: d(1), time: "05:30" });
    expect(screen.getByText(t("summary.nightOf", { date: formatDate(night, "en") }))).toBeTruthy();
  }, 20000);

  it("reads the config again when a date it offered has passed, so a page left open moves on", async () => {
    const user = userEvent.setup();
    let over = false;
    const { engine, dayCalls } = setup({
      availability: (date) => (over && date === night ? { times: [], reason: "past_date" } : { times: ["20:00"], reason: null }),
    });
    await user.click(await radio("20:00"));
    // The day changes at the venue while the page stays open.
    over = true;
    engine.config = { ...engine.config, currentNight: d(1) };
    await user.click(screen.getByRole("button", { name: t("action.continue") }));
    await user.click(await screen.findByRole("button", { name: t("action.back") }));
    expect(await screen.findByText(t("times.pastDate"))).toBeTruthy();
    await waitFor(() => expect(dateInput().min).toBe(d(1)));
    expect(dateInput().max).toBe(d(21));
    await waitFor(() => expect(dayCalls.at(-1)).toBe(d(1)));
    await waitFor(() => expect(chip(d(1))).toBeTruthy());
    expect(chip(night)).toBeNull();
    expect(prev().disabled).toBe(true);
  });

  it("does not open the strip before it for a date typed earlier", async () => {
    const { dayCalls } = setup();
    await radio("20:00");
    fireEvent.change(dateInput(), { target: { value: d(40) } });
    await waitFor(() => expect(dayCalls.at(-1)).toBe(d(40)));
    fireEvent.change(dateInput(), { target: { value: d(-3) } });
    await waitFor(() => expect(dayCalls.at(-1)).toBe(night));
  });
});
