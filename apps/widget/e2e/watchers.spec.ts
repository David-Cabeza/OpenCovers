// The checks every journey relies on, shown a page that breaks each one. Without this a quiet run could mean that
// an engine never reports.
import { expect, layoutProblems, t, test } from "./fixtures";

test("the checks see a CSP violation, a page error, a console error and an overflow", async ({ page, guest, newVenue }) => {
  const venue = await newVenue();
  await page.goto(`/w/${venue.bookingKey}`);
  await expect(page.getByRole("heading", { name: t("step.choose") })).toBeVisible();

  await page.evaluate(() => {
    // The widget's policy allows requests to its own origin only.
    fetch("https://elsewhere.example/").catch(() => undefined);
    setTimeout(() => {
      throw new Error("thrown on purpose");
    });
    console.error("logged on purpose");
    const wide = document.createElement("button");
    wide.textContent = "x".repeat(200);
    wide.style.whiteSpace = "nowrap";
    document.querySelector("main")!.append(wide);
  });

  const seen = () => guest.problems.join("\n");
  await expect.poll(seen).toContain("CSP: connect-src");
  await expect.poll(seen).toContain("thrown on purpose");
  await expect.poll(seen).toContain("logged on purpose");
  const layout = await page.evaluate(layoutProblems, page.viewportSize()!.width);
  expect(layout.join("\n")).toMatch(/px (wide in|window)|ends at|sticks/);
  guest.problems.length = 0;
});
