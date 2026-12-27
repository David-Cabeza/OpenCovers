// The list of blocked guests, which has no screen of its own: an admin's session blocks an email and a
// phone through the API, the booking page then refuses them without saying why and takes another guest, the team log
// shows it, and unblocking lets the guest in.
import { API, run, seedLog, WEB } from "../harness.mjs";
import { need, RUN, send, show } from "../own-venue.mjs";

const key = seedLog().match(/Booking widget: \S+\/w\/(\S+)/)[1];
const neighbour = `Verify vecino ${RUN}`;
const readKey = seedLog().match(/^Read key: +(\S+)/m)[1];
const guest = `Verify bloqueo ${RUN}`;
const email = `bloqueo.${RUN}@example.com`;
const phone = `+34600${String(Date.now()).slice(-6)}`;
const night = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);
// The end of a range is not in it.
const after = new Date(Date.parse(night) + 86_400_000).toISOString().slice(0, 10);

await run("blocklist", async ({ page, step, answer, get, read }) => {
  let V;
  let entry;
  const list = async (method, route, body) => {
    const res = await send(page.context(), method, `${V}/blocklist${route}`, body);
    answer(`${method} ${V}/blocklist${route} -> ${res.status}`, res.body);
    return res;
  };
  const bookings = async (name) =>
    (await read(`${V}/reservations/search?nightStart=${night}&nightEnd=${after}`)).reservations.filter((r) => r.guest.name === name);
  /** Books in the widget, and gives what the server answered to its last button. */
  const book = async (name, contact) => {
    await page.goto(`${WEB}/w/${key}`);
    await page.getByRole("heading", { name: "Elige día, personas y hora" }).waitFor();
    await page.locator("input[type=date]").fill(night);
    // By its date: the times of the day shown before are there for a moment more.
    await page.locator(`input[type=radio][name$='-time'][value^='${night}']`).first().check({ force: true });
    await page.getByRole("button", { name: "Continuar" }).tap();
    await page.getByRole("heading", { name: "Tu mesa" }).waitFor();
    await page.getByRole("button", { name: "Continuar" }).tap();
    await page.getByLabel("Nombre").fill(name);
    await page.getByLabel("Email o teléfono").fill(contact);
    const answered = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/reservations"));
    await page.getByRole("button", { name: "Reservar" }).tap();
    const res = await answered;
    return { status: res.status(), body: await res.json() };
  };
  /** The page says what it says of any failure it does not know, and the server that it declined the guest. */
  const refuses = async (contact) => {
    const { status, body } = await book(guest, contact);
    need(status === 409 && body.code === "booking_declined", `the server answers ${status} ${body.code}`);
    const alert = page.getByRole("alert");
    await show(alert);
    const said = (await alert.innerText()).trim();
    need(said === "No hemos podido completar la reserva en línea. Inténtalo más tarde o ponte en contacto con el restaurante.", `it says: ${said}`);
    need((await page.getByRole("heading", { name: "Reserva confirmada" }).count()) === 0, "it is confirmed");
  };

  await step("an admin blocks an email", async () => {
    V = `/v1/venues/${(await get("/v1/venues")).venues[0].id}`;
    const { status, body } = await list("POST", "", { contact: email.toUpperCase(), reason: "no_show" });
    need(status === 200 && body.entries.length === 1 && body.entries[0].created, `${status}, not one new entry`);
    entry = body.entries[0];
  });
  await step("blocking it again adds nothing", async () => {
    const { body } = await list("POST", "", { contact: email });
    need(body.entries[0].id === entry.id && body.entries[0].created === false, "another entry");
  });
  await step("the list and the search have it, without the email", async () => {
    const all = await list("GET", "");
    const found = await list("POST", "/lookup", { contact: email });
    need(all.body.entries.some((e) => e.id === entry.id), "not in the list");
    need(found.body.entries.length === 1 && found.body.entries[0].reason === "no_show" && found.body.entries[0].active, "not found by its email");
    need(!JSON.stringify([all.body, found.body]).toLowerCase().includes(email), "the answer gives the email away");
  });
  await step("a key to read cannot read the list", async () => {
    const res = await fetch(`${API}${V}/blocklist`, { headers: { apikey: readKey } });
    answer(`the list with a key -> ${res.status}`, await res.text());
    need(res.status === 403, `it answers ${res.status}`);
  });

  await step("the blocked guest cannot book, and is not told why", async () => {
    await refuses(email);
  });
  await step("the server has no booking of theirs", async () => {
    need((await bookings(guest)).length === 0, "it was booked");
  });
  await step("another guest books meanwhile", async () => {
    const { status } = await book(neighbour, `vecino.${RUN}@example.com`);
    need(status === 200, `the server answers ${status}`);
    await page.getByRole("heading", { name: "Reserva confirmada" }).waitFor();
  });
  await step("the server has the booking of the other guest", async () => {
    const found = await bookings(neighbour);
    need(found.length === 1 && found[0].status === "booked", `${found.length} bookings`);
  });
  await step("the team log shows the block", async () => {
    await page.goto(`${WEB}/?view=team`);
    const row = page.getByRole("row").filter({ hasText: "Cliente bloqueado" }).filter({ hasText: entry.id.slice(0, 8) });
    await show(row);
  });

  await step("the admin takes the block away", async () => {
    need((await list("DELETE", `/${entry.id}`)).status === 200, "it was not removed");
    need((await list("POST", "/lookup", { contact: email })).body.entries.length === 0, "it is still found");
  });
  await step("the same guest books", async () => {
    const { status } = await book(guest, email);
    need(status === 200, `the server answers ${status}`);
    await page.getByRole("heading", { name: "Reserva confirmada" }).waitFor();
  });
  await step("the server has their booking", async () => {
    const found = await bookings(guest);
    need(found.length === 1 && found[0].status === "booked", `${found.length} bookings`);
  });

  let phoneEntry;
  await step("an admin blocks a phone", async () => {
    const { status, body } = await list("POST", "", { contact: phone });
    need(status === 200 && body.entries.length === 1 && body.entries[0].created, `${status}, not one new entry`);
    phoneEntry = body.entries[0];
  });
  await step("whoever books with it is refused in the same words", async () => {
    await refuses(phone);
  });
  await step("the admin takes that block away too", async () => {
    need((await list("DELETE", `/${phoneEntry.id}`)).status === 200, "it was not removed");
    need((await list("POST", "/lookup", { contact: phone })).body.entries.length === 0, "it is still found");
  });
  await step("the server has each block in the log, and who did it", async () => {
    const { userId } = (await get("/v1/account")).account;
    const log = (await read(`${V}/audit`)).entries.slice(0, 4).map((e) => [e.action, e.blocklistEntryId, e.actorUserId]);
    const wanted = [["guest_unblocked", phoneEntry.id, userId], ["guest_blocked", phoneEntry.id, userId], ["guest_unblocked", entry.id, userId], ["guest_blocked", entry.id, userId]];
    need(JSON.stringify(log) === JSON.stringify(wanted), `the log is ${JSON.stringify(log)}`);
  });
});
