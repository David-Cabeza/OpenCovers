// The waitlist on a tablet: add two parties, seat one and take the other off. Each result is read back from the server.
import { run, WEB } from "../harness.mjs";

const RUN = Date.now().toString(36).slice(-4);
const [SEATED, LEFT] = ["sienta", "sevaya"].map((what) => `Prueba ${what} ${RUN}`);
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("waitlist", async ({ page, step, get, read, reply }) => {
  const dialog = page.getByRole("dialog");
  const row = (name) => page.locator("[data-slot=waitlist-row]").filter({ hasText: name });
  let V;
  const waiting = async () => (await read(`${V}/waitlist`)).entries.filter((e) => [SEATED, LEFT].includes(e.guestName)).map((e) => e.guestName);

  await step("open the waitlist", async () => {
    V = `/v1/venues/${(await get("/v1/venues")).venues[0].id}`;
    await page.goto(`${WEB}/?view=waitlist`);
    await page.getByRole("heading", { name: "Lista de espera" }).waitFor();
  });

  await step("add two parties", async () => {
    for (const name of [SEATED, LEFT]) {
      await page.getByRole("button", { name: "Añadir", exact: true }).tap();
      await dialog.getByLabel("Nombre del cliente").fill(name);
      await dialog.getByRole("button", { name: "Añadir a la lista de espera" }).tap();
      await dialog.waitFor({ state: "detached" });
      await row(name).waitFor();
    }
    await page.reload();
    await row(LEFT).waitFor();
  });
  await step("the server lists both", async () => {
    need((await waiting()).length === 2, "not both are waiting");
  });

  await step("another day shows neither, and the filter comes off", async () => {
    const later = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await page.getByLabel("Ver la lista de espera de un día").fill(later);
    await row(SEATED).waitFor({ state: "detached" });
    need((await row(LEFT).count()) === 0, "a party with no date shows on another day");
    await page.getByRole("button", { name: "Volver a la lista actual", exact: true }).tap();
    await row(SEATED).waitFor();
    await row(LEFT).waitFor();
  });
  await step("seat one", async () => {
    await row(SEATED).getByRole("button", { name: "Sentar", exact: true }).tap();
    await row(SEATED).waitFor({ state: "detached" });
    await page.reload();
    await row(LEFT).waitFor();
    need((await row(SEATED).count()) === 0, "the seated party is still waiting");
  });
  await step("the server has a seated booking for them", async () => {
    const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const { reservations } = await read(`${V}/reservations/search?nightStart=${day(-1)}&nightEnd=${day(1)}`);
    need(reservations.some((r) => r.guest.name === SEATED && r.status === "seated"), "no seated booking");
    need(!(await waiting()).includes(SEATED), "still on the waitlist");
  });

  await step("take the other off, after being asked", async () => {
    await row(LEFT).getByRole("button", { name: "Quitar de la lista de espera" }).tap();
    await reply(dialog.getByRole("button", { name: "Quitar de la lista" }));
    await dialog.waitFor({ state: "detached" });
    await page.reload();
    await page.getByRole("heading", { name: "Lista de espera" }).waitFor();
    await row(LEFT).waitFor({ state: "detached" });
  });
  await step("the server lists neither", async () => {
    need((await waiting()).length === 0, "someone is still waiting");
  });
});
