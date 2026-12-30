// Nothing may move under a guest's finger. Each test lets an answer arrive while a press is down, the moment when a
// control that moves makes the press land on nothing or on its neighbour.
import type { Locator, Page } from "@playwright/test";
import { dayChip, expect, t, test } from "./fixtures";

interface Late {
  route: "days" | "availability";
  /** Which answer of that route arrives late, from 1. */
  nth: number;
  /** What the guest does that lets it in. */
  event: "mousedown" | "change" | "click";
  on: string;
}

/** Keeps answers back until the guest acts, or for a second when the page does not let them act yet. */
async function arriveLate(page: Page, ...late: Late[]) {
  // This runs in the page, so it uses nothing from this file.
  await page.addInitScript((late) => {
    const w = window as any;
    const real = window.fetch;
    const seen: Record<string, number> = {};
    const acted = late.map(
      ({ event, on }) =>
        new Promise<void>((resolve) =>
          // After the event, so the page has dealt with it before the answer is in.
          document.addEventListener(event, (e) => (e.target as Element).closest(on) && setTimeout(resolve), true),
        ),
    );
    window.fetch = async (input, init) => {
      const answer = await real(input, init);
      const route = String(input).match(/\/(days|availability)\?/)?.[1];
      if (!route) return answer;
      seen[route] = (seen[route] ?? 0) + 1;
      const which = late.findIndex((one) => one.route === route && one.nth === seen[route]);
      if (which < 0) return answer;
      const body = await answer.json();
      answer.json = async () => body;
      w.ocHeld = true;
      await Promise.race([acted[which], new Promise((given) => setTimeout(given, 1000))]);
      return answer;
    };
  }, late);
}

const held = (page: Page) => page.waitForFunction(() => (window as any).ocHeld);
/** A press as long as a person's. An instant one is over before the page can move. */
const press = (target: Locator) => target.click({ delay: 150 });
const time = (page: Page, name: string) => page.getByRole("radio", { name });

test("the lost-link form opens when the times arrive during the press", async ({ page, newVenue }) => {
  const venue = await newVenue();
  await arriveLate(page, { route: "availability", nth: 1, event: "mousedown", on: "[aria-expanded]" });
  await page.goto(`/w/${venue.bookingKey}`);
  await held(page);
  await press(page.getByRole("button", { name: t("lost.open") }));
  await expect(page.getByLabel(t("lost.email"))).toBeVisible();
});

test("the day pressed is the day chosen when the times arrive during the press", async ({ page, newVenue }) => {
  const venue = await newVenue();
  const date = venue.day(9);
  await arriveLate(page, { route: "availability", nth: 1, event: "mousedown", on: "[aria-pressed]" });
  await page.goto(`/w/${venue.bookingKey}`);
  await held(page);
  // The guest has moved the strip to see later days.
  await dayChip(page, date).evaluate((day) => day.parentElement!.scrollTo({ left: 9999, behavior: "instant" }));
  await press(dayChip(page, date));
  await expect(page.getByLabel(t("field.date"), { exact: true })).toHaveValue(date);
  await expect(dayChip(page, date)).toHaveAttribute("aria-pressed", "true");
});

test("Continue takes the time chosen for a date typed before the days arrive", async ({ page, newVenue }) => {
  const venue = await newVenue();
  const date = venue.day(3);
  await arriveLate(
    page,
    { route: "days", nth: 1, event: "change", on: "[type=radio]" },
    { route: "availability", nth: 2, event: "click", on: "[type=submit]" },
  );
  await page.goto(`/w/${venue.bookingKey}`);
  await held(page);
  await page.getByLabel(t("field.date"), { exact: true }).fill(date);
  await press(time(page, "14:15"));
  await expect(dayChip(page, date)).toBeVisible();
  await press(page.getByRole("button", { name: t("action.continue"), exact: true }));
  await expect(page.getByRole("heading", { name: t("step.summary") })).toBeVisible();
});

test("the time pressed is the time chosen when the days of a new party arrive during the press", async ({ page, newVenue }) => {
  const venue = await newVenue();
  await arriveLate(page, { route: "days", nth: 2, event: "mousedown", on: "label" });
  await page.goto(`/w/${venue.bookingKey}`);
  await expect(page.getByRole("radio").first()).toBeVisible();
  // Not tonight: its 14:15 is gone once the venue's clock passes it.
  await page.getByLabel(t("field.date"), { exact: true }).fill(venue.day(5));
  await page.getByLabel(t("field.party"), { exact: true }).selectOption("3");
  await held(page);
  await press(time(page, "14:15"));
  await expect(time(page, "14:15")).toBeChecked();
});
