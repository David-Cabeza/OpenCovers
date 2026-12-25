// The guest journeys of issue #175, each through the screens a guest uses, with the result read back from the server.
import { randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { CATALOGS, translator, type Locale } from "../src/messages";
import { EARLIER_LINK } from "../test/earlier-link";
import { dayAndMonth, dayChip, expect, sentMail, t, test, type Guest, type Venue } from "./fixtures";

/** The first mail to an address with that subject, rendered in a tab of its own as the guest's mail app would show it. */
async function openMail(context: BrowserContext, address: string, subject: RegExp) {
  const find = () => sentMail().find((mail) => [mail.to].flat().includes(address) && subject.test(mail.subject ?? ""));
  await expect.poll(() => find()?.subject).toMatch(subject);
  const tab = await context.newPage();
  await tab.setContent(find()!.html!);
  return { tab, mail: find()! };
}

/** Books through the widget and returns the link of the done screen. */
async function book(context: BrowserContext, guest: Guest, venue: Venue, booking: { date: string; name: string; email: string }) {
  const page = await context.newPage();
  await page.goto(`/w/${venue.bookingKey}`);
  await guest.press(dayChip(page, booking.date));
  await guest.press(page.getByRole("radio", { name: "14:15" }));
  await guest.press(page.getByRole("button", { name: t("action.continue"), exact: true }));
  await expect(page.getByRole("heading", { name: t("step.summary") })).toBeFocused();
  await guest.press(page.getByRole("button", { name: t("action.continue"), exact: true }));
  await page.getByLabel(t("field.name")).fill(booking.name);
  await page.getByLabel(t("field.contact")).fill(booking.email);
  await guest.press(page.getByRole("button", { name: t("action.book"), exact: true }));
  await expect(page.getByRole("heading", { name: t("done.title") })).toBeFocused();
  const link = await page.getByLabel(t("done.linkTitle")).inputValue();
  await page.close();
  return link;
}

test("a guest books a table, changes it from the link, and cancels", async ({ page, context, guest, newVenue }) => {
  const venue = await newVenue();
  const stripDay = venue.day(5);
  // Past the strip's first 12 days, so typing it has to move the strip too.
  const date = venue.day(20);
  const email = "nuria.sol@example.com";
  await page.addInitScript(() => {
    const w = window as any;
    w.ocHold = new Promise<void>((release) => (w.ocRelease = release));
  });
  const heading = (name: string) => page.getByRole("heading", { name });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dateField = page.getByLabel(t("field.date"), { exact: true });

  await test.step("choose the day, the party and the time", async () => {
    await page.goto(`/w/${venue.bookingKey}`);
    await expect(heading(t("step.choose"))).toBeVisible();
    await expect(page.getByRole("radio").first()).toBeVisible();
    // The first step takes no focus: inside an iframe, focus would scroll the host page to the widget.
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await guest.step(page, "choose");

    await guest.press(dayChip(page, stripDay));
    await expect(dayChip(page, stripDay)).toHaveAttribute("aria-pressed", "true");
    await expect(dateField).toHaveValue(stripDay);

    await dateField.fill("");
    await expect(page.getByText(t("times.pickDate"))).toBeVisible();
    await guest.step(page, "date field empty");

    await dateField.fill(date);
    await expect(dayChip(page, date)).toHaveAttribute("aria-pressed", "true");
    await page.getByLabel(t("field.party"), { exact: true }).selectOption("3");
    await expect(dayChip(page, date)).toHaveAttribute("aria-pressed", "true");
    const time = page.getByRole("radio", { name: "14:15" });
    await guest.press(time);
    await expect(time).toBeChecked();
    await guest.step(page, "time chosen");
    await guest.press(button(t("action.continue")));
  });

  await test.step("check the summary", async () => {
    await expect(heading(t("step.summary"))).toBeFocused();
    const summary = page.getByRole("list").filter({ hasText: t("field.time") });
    await expect(summary).toContainText(dayAndMonth(date));
    await expect(summary).toContainText("14:15");
    await expect(summary).toContainText(t("field.partyOption", { n: 3 }));
    await guest.step(page, "summary");
    await guest.press(button(t("action.continue")));
  });

  await test.step("give the details and book", async () => {
    await expect(heading(t("step.details"))).toBeFocused();
    await guest.press(button(t("action.book")));
    await expect(page.getByLabel(t("field.name"))).toBeFocused();
    await guest.step(page, "details missing");

    await page.getByLabel(t("field.name")).fill("Nuria Sol");
    await page.getByLabel(t("field.contact")).fill(email);
    await page.getByLabel(t("field.note")).fill("Cumpleaños");
    await guest.press(button(t("action.book")));
    await expect(page.getByText(t("progress.checking", { percent: "" }).split("…")[0])).toBeVisible();
    await expect(button(t("action.book"))).toBeDisabled();
    await guest.step(page, "checking the form");
    await page.evaluate(() => (window as any).ocRelease());

    await expect(heading(t("done.title"))).toBeFocused();
    // The proof of work ran in a worker. Without one the widget solves on the page and records nothing here.
    expect(await page.evaluate(() => (window as any).ocPow[0].solution)).toMatch(/^\d+$/);
    expect(await venue.agenda(date)).toMatchObject([
      { time: "14:15", partySize: 3, status: "booked", commentary: "Cumpleaños", guest: { name: "Nuria Sol", contact: email } },
    ]);
    await guest.step(page, "confirmation");
  });

  const link = await page.getByLabel(t("done.linkTitle")).inputValue();
  await test.step("copy the link", async () => {
    expect(link).toMatch(/\/r\?lang=es#[0-9a-f-]{36}\.[\w-]{43}$/);
    await guest.press(button(t("action.copy")));
    await expect(page.getByText(t("action.copied"))).toBeVisible();
    // Read the clipboard by pasting with the keyboard, which needs no permission API and works in all three engines.
    await page.evaluate(() => document.body.appendChild(document.createElement("textarea")).focus());
    await page.keyboard.press("ControlOrMeta+v");
    await expect(page.locator("body > textarea")).toHaveValue(link);
    await page.evaluate(() => document.querySelector("body > textarea")!.remove());
  });

  const [manage] = await Promise.all([
    context.waitForEvent("page"),
    guest.press(page.getByRole("link", { name: t("action.open") })),
  ]);
  const title = (name: string) => manage.getByRole("heading", { name });
  const action = (name: string) => manage.getByRole("button", { name, exact: true });

  await test.step("open the link in its new tab", async () => {
    await expect(title(t("manage.title"))).toBeVisible();
    // The token leaves the address bar at once.
    expect(new URL(manage.url()).hash).toBe("");
    await expect(manage.getByRole("term").first()).toBeVisible();
    await expect(manage.getByRole("definition").filter({ hasText: "Cumpleaños" })).toBeVisible();
    await guest.step(manage, "manage");
  });

  await test.step("change the party and the note", async () => {
    await guest.press(action(t("manage.edit")));
    await expect(title(t("manage.editTitle"))).toBeFocused();
    await guest.press(action(t("manage.partyLess")));
    await expect(manage.getByLabel(t("field.party"), { exact: true })).toHaveValue("2");
    await manage.getByLabel(t("field.note")).fill("Una silla alta, por favor");
    await guest.step(manage, "change");
    await guest.press(action(t("manage.save")));
    await expect(title(t("manage.title"))).toBeFocused();
    await expect(manage.getByRole("status").filter({ hasText: t("manage.saved") })).toBeVisible();
    expect(await venue.agenda(date)).toMatchObject([{ partySize: 2, commentary: "Una silla alta, por favor" }]);
    await guest.step(manage, "changed");
  });

  await test.step("cancel", async () => {
    await guest.press(action(t("manage.cancel")));
    await expect(title(t("manage.cancelTitle"))).toBeFocused();
    await guest.step(manage, "cancel question");
    await guest.press(action(t("manage.cancelConfirm")));
    await expect(title(t("manage.cancelledTitle"))).toBeFocused();
    expect(await venue.agenda(date)).toMatchObject([{ status: "cancelled" }]);
    await guest.step(manage, "cancelled");
  });
});

test("a guest changes one booking and cancels another from the confirmation email", async ({ context, guest, newVenue }) => {
  const venue = await newVenue();
  // Every test writes to the one mailbox, so the addresses and the name say whose mail this is.
  const run = randomUUID().slice(0, 8);
  const guestName = `Marina ${run}`;

  /** Opens the confirmation and presses its button, which leads to the same link the done screen showed. */
  async function follow(email: string, link: string) {
    const { tab, mail } = await openMail(context, email, /^Reserva confirmada/);
    expect(mail.text).toContain(link);
    await guest.step(tab, "confirmation email");
    await guest.press(tab.getByRole("link", { name: "Gestionar mi reserva", exact: true }));
    await expect(tab.getByRole("heading", { name: t("manage.title") })).toBeVisible();
    return tab;
  }

  const changed = { date: venue.day(5), email: `change.${run}@example.com` };
  const cancelled = { date: venue.day(6), email: `cancel.${run}@example.com` };
  const changeLink = await book(context, guest, venue, { ...changed, name: guestName });
  const cancelLink = await book(context, guest, venue, { ...cancelled, name: guestName });

  await test.step("change the party from the email", async () => {
    const tab = await follow(changed.email, changeLink);
    await guest.press(tab.getByRole("button", { name: t("manage.edit"), exact: true }));
    await guest.press(tab.getByRole("button", { name: t("manage.partyMore"), exact: true }));
    await guest.press(tab.getByRole("button", { name: t("manage.save"), exact: true }));
    await expect(tab.getByRole("status").filter({ hasText: t("manage.saved") })).toBeVisible();
    expect(await venue.agenda(changed.date)).toMatchObject([{ partySize: 3, status: "booked" }]);
    await guest.step(tab, "changed from the email");

    const change = await openMail(context, changed.email, /^Reserva modificada/);
    expect(change.mail.text).toContain("usa el enlace que recibiste al reservar");
    expect(change.mail.text).not.toContain("/r?");
    await guest.step(change.tab, "change email");
  });

  await test.step("cancel from the email", async () => {
    const tab = await follow(cancelled.email, cancelLink);
    await guest.press(tab.getByRole("button", { name: t("manage.cancel"), exact: true }));
    await guest.press(tab.getByRole("button", { name: t("manage.cancelConfirm"), exact: true }));
    await expect(tab.getByRole("heading", { name: t("manage.cancelledTitle") })).toBeFocused();
    expect(await venue.agenda(cancelled.date)).toMatchObject([{ status: "cancelled" }]);
    await guest.step(tab, "cancelled from the email");

    const goodbye = await openMail(context, cancelled.email, /^Reserva cancelada/);
    expect(goodbye.mail.text).not.toContain("/r?");
    await guest.step(goodbye.tab, "cancellation email");

    const notice = () =>
      sentMail().find((mail) => [mail.to].flat().includes("avisos@example.invalid") && mail.text?.includes("cancelada por el cliente") && mail.text.includes(guestName));
    await expect.poll(() => notice()?.subject).toMatch(/^Reserva cancelada: 2 personas/);
    expect(notice()!.text).not.toContain("/r?");
    const venueTab = await context.newPage();
    await venueTab.setContent(notice()!.html!);
    await guest.step(venueTab, "venue notice of the cancellation");
  });
});

test("a guest who asks for another link keeps the one they had, and every text says so", async ({ context, guest, newVenue }) => {
  const venue = await newVenue();
  const run = randomUUID().slice(0, 8);
  const booking = { date: venue.day(5), name: `Irene ${run}`, email: `lost.${run}@example.com` };
  const oldLink = await book(context, guest, venue, booking);

  /** Opens the lost-link form of the booking page and gives the panel the guest reads. */
  async function lostLink(locale: Locale) {
    const say = translator(locale);
    const page = await context.newPage();
    await page.goto(`/w/${venue.bookingKey}?lang=${locale}`);
    const entry = page.getByRole("button", { name: say("lost.open"), exact: true });
    await guest.press(entry);
    return { page, say, panel: page.locator(`[id="${await entry.getAttribute("aria-controls")}"]`) };
  }

  const newLink = await test.step("ask for another link", async () => {
    const { page, panel } = await lostLink("es");
    await panel.getByLabel(t("lost.email"), { exact: true }).fill(booking.email);
    await guest.press(panel.getByRole("button", { name: t("lost.send"), exact: true }));
    await expect(panel.getByRole("status")).toHaveText(t("lost.sent"));
    await guest.step(page, "another link asked for");

    const { tab, mail } = await openMail(context, booking.email, /^Tu enlace para gestionar/);
    await guest.step(tab, "link email");
    expect(mail.text).toMatch(EARLIER_LINK.es.works);
    expect(mail.text).not.toMatch(EARLIER_LINK.es.ends);
    return mail.text!.match(/http\S+\/r\?\S+/)![0];
  });

  await test.step("both links open the booking", async () => {
    expect(newLink).not.toBe(oldLink);
    for (const [name, link] of Object.entries({ "old link": oldLink, "new link": newLink })) {
      const tab = await context.newPage();
      await tab.goto(link);
      await expect(tab.getByRole("heading", { name: t("manage.title") }), name).toBeVisible();
      await guest.step(tab, name);
    }
  });

  for (const locale of Object.keys(CATALOGS) as Locale[]) {
    await test.step(`the form says so in ${locale}`, async () => {
      const { page, panel } = await lostLink(locale);
      await guest.step(page, `lost link form ${locale}`);
      const text = await panel.innerText();
      expect.soft(text, locale).toMatch(EARLIER_LINK[locale].works);
      expect.soft(text, locale).not.toMatch(EARLIER_LINK[locale].ends);
      await page.close();
    });
  }
});

test("a guest joins the waitlist of a full day and leaves it from the link", async ({ page, context, guest, newVenue }) => {
  // Two hours of turn time against a one-hour service: one booking at the only table fills the day.
  const venue = await newVenue({ openStart: "20:00", openEnd: "21:00" });
  const date = venue.day(6);
  // Every test writes to the one mailbox, so the address says whose mail this is.
  const email = `pablo.${randomUUID()}@example.com`;
  await venue.seat(date, "20:00", 4);
  expect(await venue.dayStatus(date, 2)).toBe("full");
  const heading = (name: string) => page.getByRole("heading", { name });
  const button = (name: string) => page.getByRole("button", { name, exact: true });

  await test.step("see that the day is full", async () => {
    await page.goto(`/w/${venue.bookingKey}`);
    await guest.press(dayChip(page, date));
    await expect(page.getByText(t("waitlist.fullTitle"))).toBeVisible();
    await expect(button(t("strip.nextFree"))).toBeVisible();
    await guest.step(page, "full day");
    await guest.press(button(t("waitlist.join")));
  });

  await test.step("join", async () => {
    await expect(heading(t("step.waitlist"))).toBeFocused();
    await guest.step(page, "waitlist empty");
    await guest.press(button(t("waitlist.submit")));
    await expect(page.getByLabel(t("field.name"))).toBeFocused();
    await page.getByLabel(t("field.name")).fill("Pablo Serrano");
    await page.getByRole("textbox", { name: t("waitlist.email") }).fill(email);
    await page.getByLabel(t("waitlist.from")).fill("20:00");
    await page.getByLabel(t("waitlist.to")).fill("21:00");
    await guest.step(page, "waitlist filled");
    await guest.press(button(t("waitlist.submit")));
    await expect(heading(t("waitlist.done.title"))).toBeFocused();
    expect(await venue.waiting(date)).toMatchObject([
      { guestName: "Pablo Serrano", guestContact: email, partySize: 2, windowStart: "20:00", windowEnd: "21:00" },
    ]);
    await guest.step(page, "joined");
  });

  const link = await page.getByLabel(t("waitlist.done.linkTitle")).inputValue();
  expect(link).toMatch(/\/r\/waitlist\?lang=es#[0-9a-f-]{36}\.[\w-]{43}$/);
  // The same link went out by email, to the fake provider and nowhere else.
  await expect.poll(() => sentMail().find((mail) => [mail.to].flat().includes(email))?.text).toContain(link);

  const [manage] = await Promise.all([
    context.waitForEvent("page"),
    guest.press(page.getByRole("link", { name: t("action.open") })),
  ]);

  await test.step("leave from the link", async () => {
    await expect(manage.getByRole("heading", { name: t("waitlist.manage.title") })).toBeVisible();
    expect(new URL(manage.url()).hash).toBe("");
    await expect(manage.getByRole("definition").filter({ hasText: "20:00 – 21:00" })).toBeVisible();
    await guest.step(manage, "waitlist entry");
    await guest.press(manage.getByRole("button", { name: t("waitlist.manage.leave") }));
    await expect(manage.getByRole("heading", { name: t("waitlist.manage.leftTitle") })).toBeFocused();
    expect(await venue.waiting(date)).toEqual([]);
    await guest.step(manage, "left");
  });
});
