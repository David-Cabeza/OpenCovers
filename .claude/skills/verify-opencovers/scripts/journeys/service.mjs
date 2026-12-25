// Service screen on a tablet, by finger: plan tap, swipe a row, hold and drag a booking to another table.
import { run } from "../harness.mjs";

await run("service", async ({ page, step, log, finger, center }) => {
  const list = page.getByRole("region", { name: "Reservas de esta noche" });
  const rows = list.locator("li[data-drag-reservation]");
  const tables = page.locator("[data-object^='table:']");

  await step("service is the first screen", async () => {
    await page.getByRole("heading", { name: "Servicio" }).waitFor();
    await rows.first().waitFor();
    await tables.first().waitFor();
  });

  await step("tap a table opens its panel", async () => {
    await tables.first().tap();
    await list.getByRole("button", { name: "Volver a la lista" }).waitFor();
    if ((await tables.first().getAttribute("aria-pressed")) !== "true") throw new Error("table not marked as selected");
    await list.getByRole("button", { name: "Volver a la lista" }).tap();
    await rows.first().waitFor();
  });

  await step("swipe a row shows its actions", async () => {
    const row = rows.first();
    const from = await center(row);
    await finger(from, { x: from.x - 220, y: from.y });
    await page.waitForTimeout(300);
    const action = row.getByRole("button", { name: "Mesa", exact: true });
    const hit = await action.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
    });
    if (!hit) throw new Error("the Mesa action is still covered by the row");
    await finger({ x: from.x - 150, y: from.y }, { x: from.x + 100, y: from.y });
  });

  await step("hold and drag moves a booking to another table", async () => {
    await page.reload();
    await rows.first().waitFor();
    await tables.first().waitFor();
    const row = rows.first();
    const id = await row.getAttribute("data-drag-reservation");
    const name = (await row.locator("button span.truncate.font-medium").innerText()).trim();
  // Without a name, the message below would be looked for by its ending alone, and any name would pass.
  if (!/\p{L}/u.test(name)) throw new Error(`the row shows no guest name: "${name}"`);
    const count = await tables.count();
    for (let i = 0; i < count; i++) {
      const tableName = (await tables.nth(i).innerText()).split("\n")[0].trim();
      if ((await row.innerText()).includes(tableName)) continue;
      await finger(await center(row), await center(tables.nth(i)), { hold: 500 });
      const moved = page.getByText(`${name} pasa a ${tableName}`);
      if (!(await moved.waitFor({ timeout: 2500 }).then(() => true, () => false))) continue;
      // Read it back from the server, not from the toast.
      await page.reload();
      const after = list.locator(`li[data-drag-reservation="${id}"]`);
      await after.waitFor();
      const text = await after.innerText();
      if (!text.includes(tableName)) throw new Error(`after reload the row does not show ${tableName}: ${text}`);
      log(`     ${name} -> ${tableName} (attempt ${i + 1} of ${count})`);
      return;
    }
    throw new Error("no table accepted the booking");
  });
});
