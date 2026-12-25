// Service screen on a tablet, by finger: plan tap, zones, swipe a row, hold and drag a booking to another table, seat one, mark
// one as not come, and seat a walk-in at a free table. Each result is read back from the server.
import { run, WEB } from "../harness.mjs";

const RUN = Date.now().toString(36).slice(-4);
const [COMES, ABSENT, WALK_IN] = ["llega", "falta", "sin reserva"].map((what) => `Prueba ${what} ${RUN}`);
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("service", async ({ page, step, log, get, read, finger, center }) => {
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

  await step("a zone shows its own tables, and all of them come back", async () => {
    const zones = page.getByRole("group", { name: "Zona", exact: true }).getByRole("button");
    const all = await tables.count();
    await zones.nth(1).tap();
    await page.waitForFunction((n) => document.querySelectorAll("[data-object^='table:']").length < n, all);
    need((await zones.nth(1).getAttribute("aria-pressed")) === "true", "the zone is not marked");
    await zones.first().tap();
    await page.waitForFunction((n) => document.querySelectorAll("[data-object^='table:']").length === n, all);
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

  const dialog = page.getByRole("dialog");
  const openBooking = async (tab, name) => {
    await list.getByRole("button", { name: tab, exact: true }).tap();
    await list.getByRole("searchbox", { name: "Buscar por nombre" }).fill(name);
    await rows.filter({ hasText: name }).getByRole("button", { name }).first().tap();
    await list.getByRole("heading", { name }).waitFor();
  };
  const statusOf = async (name) => {
    const { id } = (await get("/v1/venues")).venues[0];
    const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const { reservations } = await get(`/v1/venues/${id}/reservations/search?nightStart=${day(-1)}&nightEnd=${day(2)}`);
    return (await read(`/v1/venues/${id}/reservations/${reservations.find((r) => r.guest.name === name).id}`)).status;
  };

  await step("make two bookings for tonight in the agenda", async () => {
    await page.goto(`${WEB}/?view=agenda`);
    for (const name of [COMES, ABSENT]) {
      await page.getByRole("button", { name: "Nueva reserva", exact: true }).tap();
      await dialog.getByLabel("Nombre del cliente").fill(name);
      await dialog.getByRole("button", { name: "Crear reserva" }).tap();
      await dialog.waitFor({ state: "detached" });
    }
  });
  await step("seat one from its panel", async () => {
    await page.goto(`${WEB}/?view=service`);
    await openBooking("Por llegar", COMES);
    await list.getByRole("button", { name: "Sentar", exact: true }).tap();
    await list.getByRole("button", { name: "Marcar como atendida" }).waitFor();
  });
  await step("the server has it seated", async () => need((await statusOf(COMES)) === "seated", "not seated"));
  await step("the other one did not come", async () => {
    await list.getByRole("button", { name: "Volver a la lista" }).tap();
    await openBooking("Por llegar", ABSENT);
    await list.getByRole("button", { name: "No vino" }).tap();
    await list.getByRole("button", { name: "No vino" }).waitFor({ state: "detached" });
  });
  await step("the server has it as a no-show", async () => need((await statusOf(ABSENT)) === "no_show", "not a no-show"));
  await step("seat a walk-in at a free table", async () => {
    await page.reload();
    await tables.first().waitFor();
    const free = list.getByRole("button", { name: "Sentar sin reserva" });
    const refused = page.getByText("Una de esas mesas ya está ocupada a esa hora");
    // A table that is free now can have a booking soon, and then the server refuses it: the host tries another.
    for (let i = 0; i < (await tables.count()); i++) {
      await tables.nth(i).tap();
      await list.getByRole("button", { name: "Volver a la lista" }).waitFor();
      if (!(await free.isVisible())) continue;
      await free.tap();
      await dialog.getByLabel("Nombre del cliente").fill(WALK_IN);
      await dialog.getByRole("button", { name: "Sentar cliente" }).tap();
      const seated = dialog.waitFor({ state: "detached" }).then(() => true);
      if (await Promise.race([seated, refused.first().waitFor().then(() => false)])) return;
      await dialog.getByRole("button", { name: "Cancelar" }).tap();
      await seated;
      // It stays until it is closed, and would answer for the next table.
      await page.locator("[data-sonner-toast] [data-close-button]").first().tap();
      await refused.first().waitFor({ state: "detached" });
    }
    throw new Error("no free table took the walk-in");
  });
  await step("the server has the walk-in seated", async () => need((await statusOf(WALK_IN)) === "seated", "not seated"));
  await step("both leave, and their tables are free again", async () => {
    await page.reload();
    for (const name of [COMES, WALK_IN]) {
      await openBooking("En sala", name);
      await list.getByRole("button", { name: "Marcar como atendida" }).tap();
      await list.getByRole("button", { name: "Marcar como atendida" }).waitFor({ state: "detached" });
      await list.getByRole("button", { name: "Volver a la lista" }).tap();
    }
  });
  await step("the server has both as attended", async () => {
    for (const name of [COMES, WALK_IN]) need((await statusOf(name)) === "attended", `${name} is not attended`);
  });
});
