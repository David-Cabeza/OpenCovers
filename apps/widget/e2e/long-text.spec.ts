// A guest pastes more than a field holds. The page has to say so and keep every word, because the end of a note can be
// the part that matters, and the venue has to receive exactly what the guest reads in the box.
import type { Locator, Page } from "@playwright/test";
import { dayChip, expect, t, test } from "./fixtures";

const NOTE_MAX = 500;
const ending = "Y lo más importante: la silla de ruedas no pasa por la puerta estrecha.";
const longNote = "Venimos a celebrar un cumpleaños. ".repeat(30).slice(0, 700 - ending.length) + ending;

/** Copies the text and pastes it with the keyboard. `fill` sets the value from a script, which `maxlength` never cuts. */
async function paste(page: Page, field: Locator, text: string) {
  await page.evaluate((copied) => {
    const source = document.body.appendChild(document.createElement("textarea"));
    source.id = "copy-source";
    source.value = copied;
    source.select();
  }, text);
  await page.keyboard.press("ControlOrMeta+c");
  await page.evaluate(() => document.querySelector("#copy-source")!.remove());
  await field.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+v");
}

async function expectRefusedWhole(page: Page, note: Locator) {
  await expect(note).toHaveValue(longNote);
  await expect(page.getByText(t("field.charCount", { used: 700, max: NOTE_MAX }))).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: t("validate.tooLong", { max: NOTE_MAX }) })).toBeVisible();
  await expect(note).toHaveAttribute("aria-invalid", "true");
  await expect(note).toHaveAccessibleDescription(
    [t("validate.tooLong", { max: NOTE_MAX }), t("field.charCount", { used: 700, max: NOTE_MAX }), t("field.noteHint")].join(" "),
  );
}

/** Deletes from the start of the note with the keyboard until it fits, so its ending stays. */
async function shorten(page: Page, note: Locator) {
  await note.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(0, 200));
  await page.keyboard.press("Delete");
  await expect(page.getByText(t("field.charCount", { used: NOTE_MAX, max: NOTE_MAX }))).toBeVisible();
  await expect(note).not.toHaveAttribute("aria-invalid");
  const seen = await note.inputValue();
  expect(seen).toHaveLength(NOTE_MAX);
  expect(seen.endsWith(ending)).toBe(true);
  return seen;
}

test("a note that is too long is kept whole and never sent cut, on booking and on changing", async ({ page, context, guest, newVenue }) => {
  const venue = await newVenue();
  const date = venue.day(5);
  const button = (on: Page, name: string) => on.getByRole("button", { name, exact: true });

  await page.goto(`/w/${venue.bookingKey}`);
  await guest.press(dayChip(page, date));
  await guest.press(page.getByRole("radio", { name: "14:15" }));
  await guest.press(button(page, t("action.continue")));
  await guest.press(button(page, t("action.continue")));
  await page.getByLabel(t("field.name")).fill("Nuria Sol");
  await page.getByLabel(t("field.contact")).fill("nuria.sol@example.com");

  const note = page.getByLabel(t("field.note"));
  let booked = "";
  await test.step("book", async () => {
    await paste(page, note, longNote);
    await guest.step(page, "booking, note pasted");
    await expectRefusedWhole(page, note);
    await guest.press(button(page, t("action.book")));
    await expect(note).toBeFocused();
    expect(await venue.agenda(date)).toEqual([]);
    booked = await shorten(page, note);
    await guest.step(page, "booking, note shortened");
    await guest.press(button(page, t("action.book")));
    await expect(page.getByRole("heading", { name: t("done.title") })).toBeFocused();
    expect(await venue.agenda(date)).toMatchObject([{ status: "booked", commentary: booked }]);
  });

  await test.step("change", async () => {
    const [manage] = await Promise.all([
      context.waitForEvent("page"),
      guest.press(page.getByRole("link", { name: t("action.open") })),
    ]);
    await guest.press(button(manage, t("manage.edit")));
    const changed = manage.getByLabel(t("field.note"));
    await expect(changed).toHaveValue(booked);
    await paste(manage, changed, longNote);
    await guest.step(manage, "change, note pasted");
    await expectRefusedWhole(manage, changed);
    await guest.press(button(manage, t("manage.save")));
    await expect(changed).toBeFocused();
    expect(await venue.agenda(date)).toMatchObject([{ commentary: booked }]);
    await manage.keyboard.press("ControlOrMeta+End");
    await manage.keyboard.type(" Gracias.");
    await expect(changed).toHaveValue(`${longNote} Gracias.`);
    await changed.fill(`Cambiado. ${ending}`);
    await expect(changed).not.toHaveAttribute("aria-invalid");
    await guest.press(button(manage, t("manage.save")));
    await expect(manage.getByRole("status").filter({ hasText: t("manage.saved") })).toBeVisible();
    expect(await venue.agenda(date)).toMatchObject([{ commentary: `Cambiado. ${ending}` }]);
  });
});

test("a name or a contact that is too long is kept whole and not sent", async ({ page, guest, newVenue }) => {
  const venue = await newVenue();
  const date = venue.day(5);
  await page.goto(`/w/${venue.bookingKey}`);

  // Cut at 254 characters this is another address, and one that looks valid.
  const email = `${"n".repeat(240)}@example.com.es`;
  await guest.press(page.getByRole("button", { name: t("lost.open") }));
  const lost = page.getByLabel(t("lost.email"));
  await paste(page, lost, email);
  await expect(lost).toHaveValue(email);
  await guest.press(page.getByRole("button", { name: t("lost.send") }));
  await expect(page.getByText(t("validate.tooLong", { max: 254 }))).toBeVisible();
  await guest.step(page, "lost link, email too long");

  await guest.press(dayChip(page, date));
  await guest.press(page.getByRole("radio", { name: "14:15" }));
  await guest.press(page.getByRole("button", { name: t("action.continue"), exact: true }));
  await guest.press(page.getByRole("button", { name: t("action.continue"), exact: true }));
  const name = page.getByLabel(t("field.name"));
  const contact = page.getByLabel(t("field.contact"));
  const longName = "Nuria Sol y familia ".repeat(6).trim();
  await paste(page, name, longName);
  await paste(page, contact, email);
  await expect(name).toHaveValue(longName);
  await expect(contact).toHaveValue(email);
  await guest.press(page.getByRole("button", { name: t("action.book"), exact: true }));
  await expect(name).toBeFocused();
  await expect(page.getByText(t("validate.tooLong", { max: 100 }))).toBeVisible();
  await expect(contact).toHaveAccessibleDescription(t("validate.tooLong", { max: 254 }));
  await guest.step(page, "name and contact too long");
  expect(await venue.agenda(date)).toEqual([]);
});
