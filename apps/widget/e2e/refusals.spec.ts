// What the page does with a value the venue or the engine cannot take: a party over the maximum, and a character
// that PostgreSQL cannot store.
import { dayChip, expect, t, test } from "./fixtures";

test("a note with a NUL is booked without it, and a party that does not fit is refused as typed", async ({ page, context, guest, newVenue }) => {
  const venue = await newVenue();
  const date = venue.day(5);
  const refused: string[] = [];
  context.on("response", (answer) => answer.status() >= 400 && refused.push(`${answer.status()} ${answer.url()}`));

  await page.goto(`/w/${venue.bookingKey}`);
  await guest.press(dayChip(page, date));
  await guest.press(page.getByRole("radio", { name: "14:15" }));
  await guest.press(page.getByRole("button", { name: t("action.continue"), exact: true }));
  await guest.press(page.getByRole("button", { name: t("action.continue"), exact: true }));
  await page.getByLabel(t("field.name")).fill("Nuria Sol");
  await page.getByLabel(t("field.contact")).fill("nuria.sol@example.com");
  // Some clipboards drop a NUL and some keep it, so the test types it from a script.
  const note = page.getByLabel(t("field.note"));
  await note.evaluate((box: HTMLTextAreaElement) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Mesa\0 tranquila");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(await note.inputValue()).toBe("Mesa\0 tranquila");
  await guest.press(page.getByRole("button", { name: t("action.book"), exact: true }));
  await expect(page.getByRole("heading", { name: t("done.title") })).toBeFocused();
  expect(await venue.agenda(date)).toMatchObject([{ status: "booked", partySize: 2, commentary: "Mesa tranquila" }]);

  const [manage] = await Promise.all([context.waitForEvent("page"), guest.press(page.getByRole("link", { name: t("action.open") }))]);
  await guest.press(manage.getByRole("button", { name: t("manage.edit"), exact: true }));
  const party = manage.getByLabel(t("field.party"), { exact: true });
  const save = manage.getByRole("button", { name: t("manage.save"), exact: true });
  const retype = async (text: string) => {
    await party.focus();
    await manage.keyboard.press("ControlOrMeta+a");
    await manage.keyboard.type(text);
  };
  await retype("12");
  await expect(party).toHaveValue("12");
  await expect(manage.getByRole("alert").filter({ hasText: t("manage.partyMax", { n: 4 }) })).toBeVisible();
  await guest.step(manage, "change, party of 12");
  await guest.press(save);
  await expect(party).toBeFocused();
  await expect(party).toHaveValue("12");
  expect(await venue.agenda(date)).toMatchObject([{ partySize: 2 }]);
  await retype("4");
  await expect(party).not.toHaveAttribute("aria-invalid");
  await guest.press(save);
  await expect(manage.getByRole("status").filter({ hasText: t("manage.saved") })).toBeVisible();
  expect(await venue.agenda(date)).toMatchObject([{ partySize: 4 }]);
  expect(refused).toEqual([]);
});
