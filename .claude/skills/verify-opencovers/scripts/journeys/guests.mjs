// Guests screen: search, record and history, merge and undo, erasure, on a tablet, a phone and a keyboard.
// `node guests.mjs [tablet|phone|keyboard]`.
import { run, WEB } from "../harness.mjs";

const mode = process.argv[2] ?? "tablet";
const need = (ok, message) => { if (!ok) throw new Error(message); };

const options = {
  tablet: {},
  phone: { viewport: { width: 390, height: 844 } },
  keyboard: { touch: false },
}[mode];
if (!options) throw new Error(`unknown mode ${mode}`);

await run(`guests-${mode}`, async ({ page, step, log, twice, center, reply }) => {
  const api = (path, init) =>
    page.evaluate(async ([path, init]) => {
      const res = await fetch(path, init);
      return { status: res.status, body: await res.json().catch(() => null) };
    }, [path, init]);
  const venueId = (await api("/v1/venues")).body.venues[0].id;
  const V = `/v1/venues/${venueId}`;
  const count = async (name) => (await api(`${V}/guests?name=${encodeURIComponent(name)}`)).body.guests.length;

  const list = page.getByRole("region", { name: "Lista de clientes" });
  const record = page.getByRole("region", { name: "Ficha del cliente" });
  const dialog = page.getByRole("dialog");
  const search = page.getByRole("searchbox", { name: "Buscar clientes" }).first();
  const row = (text) => list.locator("[data-guest-row]").filter({ hasText: text }).first();
  const fits = async (what) => {
    const over = await page.evaluate(() => {
      const wide = [document.documentElement, ...document.querySelectorAll("main, main section, [role=dialog]")]
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0);
      return wide.map((el) => `${el.tagName} ${el.getAttribute("aria-label") ?? ""} ${el.scrollWidth}>${el.clientWidth}`);
    });
    need(over.length === 0, `${what}: scrolls sideways: ${over.join(", ")}`);
  };
  const small = async (what) => {
    // A dialog zooms in from 95%, which would measure 44 px as 41.8.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
    const found = await page.evaluate(() =>
      [...document.querySelectorAll("main button, main input, [role=dialog] button, [role=dialog] input")]
        .filter((el) => el.offsetParent !== null || el.closest("[role=dialog]"))
        .map((el) => ({ h: el.getBoundingClientRect().height, label: el.getAttribute("aria-label") ?? el.textContent.slice(0, 40) }))
        .filter((b) => b.h > 0 && b.h < 43.5)
        .map((b) => `${b.label} ${b.h}px`));
    need(found.length === 0, `${what}: targets under 44px: ${found.join(", ")}`);
  };
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    return { tag: el.tagName, label: el.getAttribute("aria-label"), row: el.dataset.guestRow ?? null, type: el.getAttribute("type") };
  });

  // Seeded through the API: what is proved here is how the screen reads bookings, not how one is made. The key is the
  // booking itself, so another run or another mode replays it and adds nothing.
  const book = async (days, time, guest, commentary = "") => {
    const date = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const made = await api(`${V}/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": `journey-guests-${date}-${time}-${guest.contact}` },
      body: JSON.stringify({ date, time, partySize: 2, guest: { name: guest.name, contact: guest.contact }, commentary }),
    });
    need(made.status === 200, `create ${made.status} ${JSON.stringify(made.body)}`);
  };
  const held = async (contact) => {
    const { guests } = (await api(`${V}/guests?contact=${encodeURIComponent(contact)}`)).body;
    return (await api(`${V}/guests/${guests[0].id}`)).body.visitCount;
  };

  const long = { name: "Maximiliana Wolfeschlegelsteinhausenbergerdorff de la Santísima Trinidad", contact: "maximiliana.wolfeschlegelsteinhausenbergerdorff.reservas@example.com" };

  let together = 0;
  await step("open the guests screen", async () => {
    const lucia = { name: "Lucía Prado", contact: "lucia.prado@example.com" };
    await book(6, "13:00", lucia, "Cumpleaños, una vela en el postre");
    await book(9, "21:00", lucia);
    await page.goto(`${WEB}/?view=guests`);
    await row("@example.com").waitFor();
  });

  if (mode === "tablet") {
    await step("list beside the placeholder", async () => {
      await record.getByText("Elige un cliente para ver su ficha").waitFor();
      const [a, b] = [await list.boundingBox(), await record.boundingBox()];
      need(a.x + a.width <= b.x, `not side by side ${JSON.stringify([a, b])}`);
      await fits("list");
      await small("list");
    });
    await step("search by name finds both records", async () => {
      await search.fill("Lucía Prado");
      await search.press("Enter");
      await row("lucia.prado.trabajo@example.com").waitFor();
      need((await list.locator("[data-guest-row]").count()) === 2, "expected two records");
    });
    await step("record with history", async () => {
      await row("lucia.prado@example.com").tap();
      await record.getByRole("heading", { name: "Lucía Prado" }).waitFor();
      await record.locator("ol li").first().getByText("Grupo de").waitFor();
      const text = await page.locator("main").innerText();
      need(!/al[eé]rg|cacahuete|gluten|vegetar|intoleran|diet/i.test(text), "dietary text on the screen");
      await fits("record");
      await small("record");
    });
    await step("merge dialog finds the duplicate", async () => {
      await record.getByRole("button", { name: "Fusionar un duplicado en este cliente" }).tap();
      await dialog.locator("[data-guest-row]").filter({ hasText: "trabajo" }).waitFor();
      need((await dialog.locator("[data-guest-row]").count()) === 1, "the target should be left out");
      await fits("dialog search");
      await small("dialog search");
    });
    await step("merge confirmation", async () => {
      await twice(await center(dialog.locator("[data-guest-row]").filter({ hasText: "trabajo" })), 150);
      await page.waitForTimeout(400);
      await dialog.getByText("1 reserva pasa a la ficha que se queda.").waitFor();
      need((await count("Lucía Prado")) === 2, "the second tap of a double tap answered");
      await fits("confirmation");
      await small("confirmation");
    });
    await step("merge", async () => {
      together = (await held("lucia.prado@example.com")) + (await held("lucia.prado.trabajo@example.com"));
      await reply(dialog.getByRole("button", { name: "Fusionar fichas" }));
      await record.getByText("Fichas fusionadas").waitFor();
      await dialog.waitFor({ state: "detached" });
      need((await count("Lucía Prado")) === 1, "the server still lists two");
      await list.locator("[data-guest-row]").nth(1).waitFor({ state: "detached" });
      await record.getByText("Reservas", { exact: true }).locator("xpath=following-sibling::dd").getByText(String(together), { exact: true }).waitFor();
    });
    await step("undo the merge", async () => {
      await record.getByRole("button", { name: "Deshacer la fusión de lucia.prado.trabajo@example.com" }).tap();
      await dialog.getByText("vuelve a la lista de clientes").waitFor();
      await small("undo dialog");
    });
    await step("undone", async () => {
      await reply(dialog.getByRole("button", { name: "Deshacer fusión" }));
      await row("trabajo").waitFor();
      await record.getByText("Fichas fusionadas").waitFor({ state: "detached" });
      need((await count("Lucía Prado")) === 2, "the server lists one");
    });
    await step("reload keeps the screen and nothing personal", async () => {
      await page.reload();
      await row("@example.com").waitFor();
      const kept = await page.evaluate(() => JSON.stringify([location.href, document.title, { ...localStorage }, { ...sessionStorage }]));
      log(`kept in the browser: ${kept}`);
      need(kept.includes("view=guests"), "view lost");
      need(!/lucia|example\.com|guestId/i.test(kept), "personal data kept");
    });
    await step("erasure elsewhere takes the record off a tablet left open", async () => {
      await search.fill("Pablo Serrano");
      await search.press("Enter");
      await row("pablo.serrano@example.com").tap();
      await record.getByRole("heading", { name: "Pablo Serrano" }).waitFor();
      const id = (await api(`${V}/guests?name=Pablo`)).body.guests[0].id;
      const erased = await api(`${V}/erasure`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guestId: id }) });
      need(erased.status === 200, `erasure ${erased.status}`);
      await record.getByText("Este cliente ya no existe.").waitFor({ timeout: 45_000 });
      await list.getByText("Ningún cliente coincide con la búsqueda").waitFor();
      const text = await page.locator("main section").allInnerTexts();
      need(!/pablo\.serrano@|Pablo Serrano/.test(text.join(" ")), "erased data still shown");
    });
  }

  if (mode === "phone") {
    await step("a long name and email wrap", async () => {
      await book(5, "16:00", long, "Sin-espacios-".repeat(12));
      await page.reload();
      await row("Maximiliana").waitFor();
      need(!(await record.isVisible()), "record pane should be hidden");
      await fits("list");
      await small("list");
    });
    await step("the record replaces the list", async () => {
      await row("Maximiliana").tap();
      await record.getByRole("heading", { name: /Maximiliana/ }).waitFor();
      await record.locator("ol li").first().getByText("Grupo de").waitFor();
      need(!(await list.isVisible()), "list should be hidden");
      need((await focused()).label === "Ficha del cliente", "record not focused");
      await fits("record");
      await small("record");
    });
    await step("back returns to the row", async () => {
      await record.getByRole("button", { name: "Volver a la lista" }).tap();
      await row("Maximiliana").waitFor();
      need((await focused()).row !== null, `focus ${JSON.stringify(await focused())}`);
    });
    await step("opening from far down the list shows the top of the record", async () => {
      const last = list.locator("[data-guest-row]").last();
      await last.scrollIntoViewIfNeeded();
      await last.tap();
      const back = record.getByRole("button", { name: "Volver a la lista" });
      await back.waitFor();
      const box = await back.boundingBox();
      need(box.y >= 0 && box.y < 844, `back button at y=${box.y}`);
      await record.getByRole("heading").first().waitFor();
      await back.tap();
      await last.waitFor();
      need((await last.boundingBox()).y < 844, "row not back in view");
      need((await focused()).row === (await last.getAttribute("data-guest-row")), `focus ${JSON.stringify(await focused())}`);
    });
    await step("the merge dialog fits a phone", async () => {
      await search.fill("Maximiliana");
      await search.press("Enter");
      await row("Maximiliana").tap();
      await record.getByRole("button", { name: "Fusionar un duplicado en este cliente" }).tap();
      await dialog.getByRole("searchbox").fill("Lucía");
      await dialog.getByRole("searchbox").press("Enter");
      await dialog.locator("[data-guest-row]").filter({ hasText: "trabajo" }).waitFor();
      await fits("dialog search");
    });
    await step("the confirmation fits a phone", async () => {
      await dialog.locator("[data-guest-row]").filter({ hasText: "trabajo" }).tap();
      await dialog.getByText("pasa a la ficha que se queda.").waitFor();
      await fits("confirmation");
      await small("confirmation");
      const box = await dialog.boundingBox();
      need(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, `dialog ${JSON.stringify(box)}`);
    });
  }

  if (mode === "keyboard") {
    await step("tab to a row and open it", async () => {
      await search.focus();
      for (let i = 0; i < 6 && (await focused()).row === null; i++) await page.keyboard.press("Tab");
      const at = await focused();
      need(at.row !== null, `no row reached ${JSON.stringify(at)}`);
      await page.keyboard.press("Enter");
      need((await focused()).label === "Ficha del cliente", `focus ${JSON.stringify(await focused())}`);
      await record.getByRole("heading").first().waitFor();
    });
    await step("escape closes the dialog and only the dialog", async () => {
      const button = record.getByRole("button", { name: "Fusionar un duplicado en este cliente" });
      await button.focus();
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await page.waitForTimeout(100);
      need(await record.getByRole("heading").first().isVisible(), "record closed with the dialog");
      need(await button.evaluate((el) => el === document.activeElement), `focus ${JSON.stringify(await focused())}`);
    });
    await step("escape returns to the row", async () => {
      await page.keyboard.press("Escape");
      const at = await focused();
      need(at.row !== null, `focus ${JSON.stringify(at)}`);
      await record.getByText("Elige un cliente para ver su ficha").waitFor();
    });
    await step("the record stays beside a row far down the list", async () => {
      const last = list.locator("[data-guest-row]").last();
      await last.focus();
      await page.keyboard.press("Enter");
      await record.getByRole("heading").first().waitFor();
      const box = await record.getByRole("heading").first().boundingBox();
      need(box.y > 0 && box.y < 820, `record heading at y=${box.y}`);
    });
    await step("merge and undo with the keyboard, focus ends on the record", async () => {
      await page.keyboard.press("Escape");
      await search.fill("Lucía Prado");
      await search.press("Enter");
      await row("lucia.prado@example.com").press("Enter");
      await record.getByRole("button", { name: "Fusionar un duplicado en este cliente" }).press("Enter");
      await dialog.locator("[data-guest-row]").filter({ hasText: "trabajo" }).press("Enter");
      await dialog.getByText("pasa a la ficha que se queda.").waitFor();
      await dialog.getByRole("button", { name: "Fusionar fichas" }).press("Enter");
      await dialog.waitFor({ state: "detached" });
      await record.getByRole("button", { name: /^Deshacer la fusión de/ }).press("Enter");
      await dialog.getByRole("button", { name: "Deshacer fusión" }).press("Enter");
      await dialog.waitFor({ state: "detached" });
      await record.getByText("Fichas fusionadas").waitFor({ state: "detached" });
      await page.waitForTimeout(200);
      const at = await focused();
      need(at.label === "Ficha del cliente", `focus ${JSON.stringify(at)}`);
    });
  }
}, options);
