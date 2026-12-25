// A guest on a phone books, keeps the link, changes the booking with it and cancels it. The link's token is not written
// to any evidence.
import { run, seedLog, WEB } from "../harness.mjs";

const key = seedLog().match(/Booking widget: \S+\/w\/(\S+)/)[1];
const guest = `Verify link ${Date.now() % 100000}`;
const night = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
// The end of a range is not in it.
const after = new Date(Date.parse(night) + 86_400_000).toISOString().slice(0, 10);
const NOTE = "Una silla alta, por favor";
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("guest-link", async ({ page, step, answer }) => {
  let link;
  const value = (label) => page.locator("dl > div").filter({ has: page.locator("dt", { hasText: label }) }).locator("dd");
  const open = async () => {
    // The page takes the token out of the address, so it is opened again and not reloaded.
    await page.goto("about:blank");
    await page.goto(link);
  };
  // What the venue holds, read with a staff session of its own.
  const readBack = async (what, ok) => {
    const staff = await page.context().browser().newContext();
    try {
      const signIn = await staff.request.post(`${WEB}/api/auth/sign-in/email`, {
        headers: { origin: WEB },
        data: { email: "demo@opencovers.test", password: "demo-password-123" },
      });
      need(signIn.ok(), `staff sign-in: ${signIn.status()}`);
      const venue = (await (await staff.request.get(`${WEB}/v1/venues`)).json()).venues[0].id;
      const found = await (await staff.request.get(`${WEB}/v1/venues/${venue}/reservations/search?nightStart=${night}&nightEnd=${after}`)).json();
      const booking = found.reservations.find((r) => r.guest.name === guest);
      answer(`the venue's booking for ${guest}`, booking ?? null);
      need(booking && ok(booking), `${what}: the server says ${JSON.stringify(booking)}`);
    } finally {
      await staff.close();
    }
  };

  await step("book a table some days ahead", async () => {
    await page.goto(`${WEB}/w/${key}`);
    await page.getByRole("heading", { name: "Elige día, personas y hora" }).waitFor();
    await page.locator("input[type=date]").fill(night);
    await page.locator("input[type=radio][name$='-time']").first().check({ force: true });
    await page.getByRole("button", { name: "Continuar" }).tap();
    await page.getByRole("heading", { name: "Tu mesa" }).waitFor();
    await page.getByRole("button", { name: "Continuar" }).tap();
    await page.getByLabel("Nombre").fill(guest);
    await page.getByLabel("Email o teléfono").fill(`${guest.replaceAll(" ", ".").toLowerCase()}@example.com`);
    await page.getByRole("button", { name: "Reservar" }).tap();
    await page.getByRole("heading", { name: "Reserva confirmada" }).waitFor({ timeout: 30_000 });
    link = await page.locator("input[readonly]").inputValue();
    need(link.startsWith(`${WEB}/r`), "the confirmation shows no link");
    // Out of the screenshot of this step: whoever holds the token can change the booking.
    await page.locator("input[readonly]").evaluate((input) => { input.value = `${input.value.split("#")[0]}#…`; });
  });

  await step("the link shows the booking", async () => {
    await open();
    await page.getByRole("heading", { name: "Tu reserva" }).waitFor();
    await value("A nombre de").filter({ hasText: guest }).waitFor();
    await value("Estado").filter({ hasText: "Confirmada" }).waitFor();
  });

  await step("change the party size and the note", async () => {
    await page.getByRole("button", { name: "Cambiar personas o comentario" }).tap();
    await page.getByRole("button", { name: "Una persona más" }).tap();
    await page.getByLabel("Comentario").fill(NOTE);
    await page.getByRole("button", { name: "Guardar cambios" }).tap();
    await page.getByText("Cambios guardados.").waitFor();
    await open();
    await value("Comentario").filter({ hasText: NOTE }).waitFor();
  });
  await step("the venue has the change", async () => {
    await readBack("change", (r) => r.partySize === 3 && r.commentary === NOTE && r.status === "booked");
  });

  await step("cancel, after being asked", async () => {
    await page.getByRole("button", { name: "Cancelar la reserva" }).tap();
    await page.getByRole("heading", { name: "¿Cancelar la reserva?" }).waitFor();
    await page.getByRole("button", { name: "Sí, cancelar" }).tap();
    await page.getByRole("heading", { name: "Reserva cancelada" }).waitFor();
  });
  await step("the link no longer works", async () => {
    await open();
    await page.getByRole("heading", { name: "Este enlace no funciona" }).waitFor();
  });
  await step("the venue has it cancelled", async () => {
    await readBack("cancel", (r) => r.status === "cancelled");
  });
}, { viewport: { width: 390, height: 844 }, signIn: false });
