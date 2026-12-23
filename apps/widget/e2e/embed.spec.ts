// The widget inside a venue's page, the way the README embeds it: framed by another site, both on https.
import { dayChip, expect, t, test } from "./fixtures";

// Both sites are made up. The browser asks for them, and the test answers: the widget's from the test API.
const venueSite = "https://venue.example";
const widgetSite = "https://book.example.test";

const iframe = (key: string, grant: string) =>
  `<iframe src="${widgetSite}/w/${key}" title="Book a table" width="100%" height="900" style="border:0"${grant}></iframe>`;

const snippets = {
  "the embed script": (key: string) => `<script src="${widgetSite}/w/embed.js" data-key="${key}"></script>`,
  "the staff app's iframe": (key: string) => iframe(key, ' allow="clipboard-write"'),
  // What a venue that pasted the snippet before it carried the grant still has.
  "an iframe without the grant": (key: string) => iframe(key, ""),
};

for (const [how, snippet] of Object.entries(snippets)) {
  test(`a guest who books through ${how} can take the link away`, async ({ page, context, baseURL, browserName, guest, newVenue }) => {
    const venue = await newVenue({ allowedOrigins: [venueSite] });
    await context.route(`${widgetSite}/**`, async (route) => {
      const url = route.request().url().replace(widgetSite, baseURL!);
      await route.fulfill({ response: await route.fetch({ url }) });
    });
    await context.route(`${venueSite}/`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          '<!doctype html><html lang="es"><meta name="viewport" content="width=device-width, initial-scale=1">' +
          `<title>Taberna</title><body style="margin:0">${snippet(venue.bookingKey)}</body></html>`,
      }),
    );

    await page.goto(`${venueSite}/`);
    const widget = page.frameLocator("iframe");
    const button = (name: string) => widget.getByRole("button", { name, exact: true });
    // Not tonight: its 14:15 is gone once the venue's clock passes it.
    const chip = dayChip(widget, venue.day(5));
    await guest.press(chip);
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await guest.press(widget.getByRole("radio", { name: "14:15" }));
    await guest.press(button(t("action.continue")));
    await expect(widget.getByRole("heading", { name: t("step.summary") })).toBeFocused();
    await guest.press(button(t("action.continue")));
    await widget.getByLabel(t("field.name")).fill("Irene Molina");
    await widget.getByLabel(t("field.contact")).fill("irene.molina@example.com");
    await guest.press(button(t("action.book")));
    await expect(widget.getByRole("heading", { name: t("done.title") })).toBeFocused();
    await guest.step(page, "confirmation in a venue page");

    const link = widget.getByLabel(t("done.linkTitle"));
    await guest.press(button(t("action.copy")));
    const copied = widget.getByText(t("action.copied"));
    if (how === "an iframe without the grant" && browserName === "chromium") {
      // Chromium refuses a frame with no clipboard grant. The guest finds the link selected, ready to copy.
      const selected = () =>
        link.evaluate((field: HTMLInputElement) => field.value.slice(field.selectionStart!, field.selectionEnd!));
      await expect.poll(selected).toBe(await link.inputValue());
      await expect(copied).toBeHidden();
      // Chromium logs the refusal itself, whether the page handles it or not. That one line is expected, and no other.
      await expect.poll(() => guest.problems).toEqual([expect.stringMatching(/^console: Permissions policy violation: The Clipboard API/)]);
      guest.problems.length = 0;
    } else {
      await expect(copied).toBeVisible();
    }
    if (how === "the embed script") {
      // The script also gives the frame the height of the widget.
      await expect
        .poll(() => page.locator("iframe").evaluate((frame) => frame.style.height))
        .toBe(`${await widget.locator("html").evaluate((root) => Math.ceil(root.getBoundingClientRect().height))}px`);
    }
    await guest.step(page, "copied");
  });
}
