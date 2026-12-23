// What a keyboard user sees on the first step, in the desktop projects: each control it reaches draws a whole ring.
import type { ElementHandle, Page } from "@playwright/test";
import { expect, t, test } from "./fixtures";

/**
 * The sides of a control where its ring does not reach the screen. A computed outline says nothing about that: a
 * scrolling or masked box can cut all of it. So compare the pixels across each edge with the outline and without.
 */
async function missingSides(page: Page, drawn: ElementHandle<HTMLElement>): Promise<string[]> {
  const { x, y, width, height } = (await drawn.boundingBox())!;
  const bands = {
    top: { x: x + width / 4, y: y - 5, width: width / 2, height: 7 },
    bottom: { x: x + width / 4, y: y + height - 2, width: width / 2, height: 7 },
    left: { x: x - 5, y: y + height / 4, width: 7, height: height / 2 },
    right: { x: x + width - 2, y: y + height / 4, width: 7, height: height / 2 },
  };
  const shoot = () => Promise.all(Object.values(bands).map((clip) => page.screenshot({ clip })));
  const withRing = await shoot();
  await drawn.evaluate((el) => el.style.setProperty("outline", "none", "important"));
  const without = await shoot();
  await drawn.evaluate((el) => el.style.removeProperty("outline"));
  return Object.keys(bands).filter((_, side) => withRing[side].equals(without[side]));
}

test("every control the keyboard reaches on the first step shows a whole focus ring", async ({ page, browserName, guest, newVenue }) => {
  const venue = await newVenue();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/w/${venue.bookingKey}`);
  await expect(page.getByRole("radio").first()).toBeVisible();
  // Safari moves to buttons and links only with Option held.
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const reached = new Set<string>();
  const last = `button ${t("action.continue")}`;

  for (let presses = 0; presses < 40 && !reached.has(last); presses++) {
    await page.keyboard.press(tab);
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLInputElement;
      const kind =
        el.getAttribute("aria-pressed") !== null
          ? "day"
          : el.getAttribute("role") === "group"
            ? "strip"
            : el.tagName === "INPUT"
              ? el.type
              : el.textContent!.trim();
      return {
        // Chromium's calendar button lives inside the date field, which then has `:focus-within` and not `:focus`.
        // The browser draws that button's ring, out of the page's reach.
        insideNativeControl: !el.matches(":focus"),
        name: `${el.tagName.toLowerCase()} ${el.tagName === "SELECT" ? "" : kind}`.trim(),
      };
    });
    if (focused.insideNativeControl || reached.has(focused.name)) continue;
    reached.add(focused.name);
    // A time or zone radio is invisible, and the chip after it draws its ring.
    const drawn = await page.evaluateHandle(() => {
      const el = document.activeElement as HTMLInputElement;
      return (el.type === "radio" ? el.nextElementSibling : el) as HTMLElement;
    });
    await guest.step(page, `focus on ${focused.name}`);
    expect.soft(await missingSides(page, drawn), `sides without a ring on ${focused.name}`).toEqual([]);
  }
  expect([...reached]).toEqual(expect.arrayContaining(["input date", "select", "button day", "input radio", last]));
});
