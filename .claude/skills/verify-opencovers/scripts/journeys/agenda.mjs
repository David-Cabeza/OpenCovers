// The agenda on a tablet: what happens to a booking after it is made. Its note, its time, its table, its history, moved to
// today to be seated and attended, a no-show and a cancellation. Each result is read back from the server.
import { run, WEB } from "../harness.mjs";

const RUN = Date.now().toString(36).slice(-4);
// No guest is called "mesa": with a run of 3xxx, "Prueba mesa 3xxx" also reads as the table "Mesa 3".
const [MAIN, ABSENT, GONE] = ["cambios", "ausente", "baja"].map((what) => `Prueba ${what} ${RUN}`);
// Past what the other journeys and the seed's own nights use.
const ahead = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
// The night running at the demo venue, whose day changes at 05:00 in Madrid.
const tonight = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(Date.now() - 5 * 3_600_000);
let night = ahead;
// The end of a range is not in it.
const nextDay = (day) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("agenda", async ({ page, step, log, get, read }) => {
  const dialog = page.getByRole("dialog");
  const row = (name) => page.locator("[data-slot=reservation-row]").filter({ hasText: name });
  const menu = async (name, item) => {
    await row(name).getByRole("button", { name: new RegExp(`^Acciones de la reserva .*${name}$`) }).tap();
    await page.getByRole("menuitem", { name: item, exact: true }).tap();
  };
  const reload = async (name = MAIN) => {
    await page.reload();
    await row(name).waitFor();
  };
  let V;
  const search = async () => (await get(`${V}/reservations/search?nightStart=${night}&nightEnd=${nextDay(night)}`)).reservations;
  const booking = async (name) => (await search()).find((r) => r.guest.name === name);
  const saved = async (name, what, ok) => {
    const found = await read(`${V}/reservations/${(await booking(name)).id}`);
    need(ok(found), `${what}: the server says ${JSON.stringify(found)}`);
    return found;
  };
  let before;

  await step("open the agenda of a night ahead", async () => {
    V = `/v1/venues/${(await get("/v1/venues")).venues[0].id}`;
    await page.goto(`${WEB}/?view=agenda&date=${night}`);
    await page.getByRole("button", { name: "Nueva reserva", exact: true }).waitFor();
  });

  await step("make three bookings", async () => {
    for (const name of [MAIN, ABSENT, GONE]) {
      await page.getByRole("button", { name: "Nueva reserva", exact: true }).tap();
      await dialog.getByLabel("Nombre del cliente").fill(name);
      await dialog.getByRole("button", { name: "Crear reserva" }).tap();
      await dialog.waitFor({ state: "detached" });
      await row(name).waitFor();
    }
    await reload();
  });

  await step("write a note on the booking", async () => {
    before = await booking(MAIN);
    await menu(MAIN, "Editar detalles");
    await dialog.getByLabel("Nota").fill(`Junto a la ventana ${RUN}`);
    await dialog.locator("button[type=submit]").tap();
    await dialog.waitFor({ state: "detached" });
  });
  await step("the server has the note", async () => {
    before = await saved(MAIN, "note", (r) => r.commentary === `Junto a la ventana ${RUN}` && r.version > before.version);
  });

  await step("move it to another time", async () => {
    await menu(MAIN, "Mover reserva");
    const free = dialog.locator("input[type=radio]:not(:checked):not(:disabled)").last();
    await free.check({ force: true });
    await dialog.getByRole("button", { name: "Mover reserva", exact: true }).tap();
    await dialog.waitFor({ state: "detached" });
    await reload();
  });
  await step("the server has the new time", async () => {
    log(`     was ${before.time}`);
    before = await saved(MAIN, "move", (r) => r.time !== before.time && r.version === before.version + 1);
  });

  let wanted;
  await step("change its table", async () => {
    const { tables } = await get(`${V}/tables`);
    const taken = (await search()).flatMap((r) => r.tables);
    wanted = tables.find((t) => !taken.includes(t.id) && t.seats >= before.partySize);
    need(wanted, "no table of the night is free to change to");
    await menu(MAIN, "Cambiar mesas");
    // The button reads "Mesa 1 · 2": the whole name, so that "Mesa 1" is not also "Mesa 10".
    const toggle = (table) => dialog.getByRole("button", { name: `${table.name} · ${table.seats}`, exact: true }).tap();
    for (const id of before.tables) await toggle(tables.find((t) => t.id === id));
    await toggle(wanted);
    await dialog.getByRole("button", { name: "Guardar mesas" }).tap();
    await dialog.waitFor({ state: "detached" });
    await reload();
    await row(MAIN).getByText(wanted.name, { exact: true }).waitFor();
  });
  await step("the server has the new table", async () => {
    before = await saved(MAIN, "table", (r) => r.tables.join() === wanted.id);
  });

  await step("its history shows what happened", async () => {
    await menu(MAIN, "Ver traza");
    await dialog.getByRole("list", { name: "Eventos" }).waitFor();
    const events = await dialog.getByText(/^Versión \d+$/).count();
    need(events >= 4, `${events} events for a booking made and changed three times`);
    await dialog.getByRole("button", { name: "Cerrar" }).first().tap();
    await dialog.waitFor({ state: "detached" });
  });

  await step("a booking of a night ahead offers no way to seat it", async () => {
    await row(MAIN).getByRole("button", { name: new RegExp(`^Acciones de la reserva .*${MAIN}$`) }).tap();
    await page.getByRole("menuitem", { name: "Mover reserva", exact: true }).waitFor();
    need((await page.getByRole("menuitem", { name: "Sentar", exact: true }).count()) === 0, "the menu offers Sentar");
    await page.keyboard.press("Escape");
  });
  await step("move it to today", async () => {
    await menu(MAIN, "Mover reserva");
    await dialog.locator("input[type=date]").fill(tonight);
    const free = dialog.locator("input[type=radio]:not(:disabled)").last();
    await free.check({ force: true });
    await dialog.getByRole("button", { name: "Mover reserva", exact: true }).tap();
    await dialog.waitFor({ state: "detached" });
    night = tonight;
    await page.goto(`${WEB}/?view=agenda&date=${night}`);
    await row(MAIN).waitFor();
  });
  await step("the server has it today", async () => {
    await saved(MAIN, "move to today", (r) => r.serviceDate === tonight && r.status === "booked");
  });

  await step("seat the party", async () => {
    await menu(MAIN, "Sentar");
    await row(MAIN).getByText("Sentada").waitFor();
    await reload();
    await row(MAIN).getByText("Sentada").waitFor();
  });
  await step("the server says it is seated", async () => {
    await saved(MAIN, "seat", (r) => r.status === "seated");
  });
  await step("mark it attended", async () => {
    await menu(MAIN, "Marcar como atendida");
    await row(MAIN).getByText("Atendida").waitFor();
    await reload();
    await row(MAIN).getByText("Atendida").waitFor();
  });
  await step("the server says it was attended", async () => {
    await saved(MAIN, "attended", (r) => r.status === "attended");
  });

  await step("mark the second a no-show", async () => {
    night = ahead;
    await page.goto(`${WEB}/?view=agenda&date=${night}`);
    await menu(ABSENT, "No se presentó");
    await reload(ABSENT);
    await row(ABSENT).getByText("No se presentó").waitFor();
  });
  await step("the server says nobody came", async () => {
    await saved(ABSENT, "no-show", (r) => r.status === "no_show");
  });

  await step("cancel the third, after being asked", async () => {
    await menu(GONE, "Cancelar");
    await dialog.getByRole("button", { name: "Cancelar reserva" }).tap();
    await dialog.waitFor({ state: "detached" });
    await reload(GONE);
    await row(GONE).getByText("Cancelada").waitFor();
  });
  await step("the server says it is cancelled", async () => {
    await saved(GONE, "cancel", (r) => r.status === "cancelled");
  });
});
