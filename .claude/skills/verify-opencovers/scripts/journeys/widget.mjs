// Guest booking on a phone: the first screen in English, then in Spanish day, time, details, confirmation, then the booking as the staff see it.
import { run, seedLog, WEB } from "../harness.mjs";

const key = seedLog().match(/Booking widget: \S+\/w\/(\S+)/)[1];
const guest = `Verify ${Date.now() % 100000}`;
const day = (ahead) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);

await run("widget", async ({ page, step, read }) => {
  await step("open the widget in English", async () => {
    await page.goto(`${WEB}/w/${key}?lang=en`);
    await page.getByRole("heading", { name: "Choose a day, party size and time" }).waitFor();
  });
  await step("open the widget", async () => {
    await page.goto(`${WEB}/w/${key}`);
    await page.getByRole("heading", { name: "Elige día, personas y hora" }).waitFor();
  });
  await step("pick a time", async () => {
    await page.locator("input[type=radio][name$='-time']").first().check({ force: true });
    await page.getByRole("button", { name: "Continuar" }).tap();
    await page.getByRole("heading", { name: "Tu mesa" }).waitFor();
    await page.getByRole("button", { name: "Continuar" }).tap();
  });
  await step("send details", async () => {
    await page.getByLabel("Nombre").fill(guest);
    await page.getByLabel("Email o teléfono").fill(`${guest.replace(" ", ".").toLowerCase()}@example.com`);
    await page.getByRole("button", { name: "Reservar" }).tap();
    await page.getByRole("heading", { name: "Reserva confirmada" }).waitFor({ timeout: 30_000 });
  });
  await step("staff can see the booking", async () => {
    await page.goto(WEB);
    await page.fill("#signin-email", "demo@opencovers.test");
    await page.fill("#signin-password", "demo-password-123");
    await page.locator("button[type=submit]").tap();
    // On a phone the sidebar is closed, so wait for the screen itself.
    await page.getByRole("heading", { name: "Servicio" }).waitFor();
  });
  await step("the server has the booking", async () => {
    const venues = await read("/v1/venues");
    const venue = (venues.venues ?? venues)[0].id;
    const found = await read(`/v1/venues/${venue}/reservations/search?${new URLSearchParams({ dateStart: day(0), dateEnd: day(90) })}`);
    if (!JSON.stringify(found).includes(guest)) throw new Error(`search does not return ${guest}`);
  });
}, { viewport: { width: 390, height: 844 }, signIn: false });
