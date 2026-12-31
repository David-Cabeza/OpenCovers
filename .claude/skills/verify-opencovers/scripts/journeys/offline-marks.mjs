// The Service screen with the wifi gone: each mark says that it is not known whether it was saved, the other tables stay
// usable, nothing is sent by itself when the network returns, and a table that is by then another party's is left alone.
// Every result is read back from the server by another device. `node offline-marks.mjs [tablet|phone]-[es|en]`.
import { clearOfTurn, run, WEB } from "../harness.mjs";
import { need, ownVenue, PASSWORD, RUN, show } from "../own-venue.mjs";

const mode = process.argv[2] ?? "tablet-es";
const [device, locale] = mode.split("-");
const viewport = { tablet: { width: 1180, height: 820 }, phone: { width: 390, height: 844 } }[device];
const words = {
  es: {
    list: "Reservas de esta noche", all: "Todas", back: "Volver a la lista", seat: "Sentar", attended: "Marcar como atendida",
    noShow: "No vino", confirmNoShow: "No se presentó", changeTable: "Cambiar mesa", saveTables: "Guardar mesas",
    edit: "Editar", name: "Nombre del cliente", contact: "Contacto", note: "Nota", save: "Guardar", cancel: "Cancelar", again: "Enviar otra vez", badge: "Sin confirmar",
    unsure: /No sabemos si se ha guardado/, confirmed: /Confirmado: se ha guardado/, taken: /ya es de otro grupo/,
    failed: /No se pudo|No se ha guardado/, tablesSaved: "Mesas asignadas", attendedSaved: "Estado cambiado a Atendida",
    noShowSaved: "Estado cambiado a No se presentó", editSaved: "Reserva actualizada",
  },
  en: {
    list: "Tonight's reservations", all: "All", back: "Back to the list", seat: "Seat", attended: "Mark as attended",
    noShow: "No-show", confirmNoShow: "No-show", changeTable: "Change table", saveTables: "Save tables",
    edit: "Edit", name: "Guest name", contact: "Contact", note: "Note", save: "Save", cancel: "Cancel", again: "Send again", badge: "Not confirmed",
    unsure: /We do not know if it was saved/, confirmed: /Confirmed: it was saved/, taken: /now belongs to another party/,
    failed: /Could not|was not saved/, tablesSaved: "Tables assigned", attendedSaved: "Status changed to Attended",
    noShowSaved: "Status changed to No-show", editSaved: "Reservation updated",
  },
}[locale];
if (!viewport || !words) throw new Error(`unknown mode ${mode}`);

/** Longer than the app takes to look again at a write in doubt. */
const LOOKED_MS = 7_000;
const [LEAVES, STAYS, COMES, MOVES, TAKES] = ["sale", "sigue", "llega", "cambia", "ocupa"].map((what) => `Prueba ${what} ${RUN}`);

// Its parties are of tonight, and it follows them on the screen of tonight.
await clearOfTurn(50);
await run(`offline-marks-${mode}`, async ({ page, person, step, log, answer }) => {
  page.setDefaultTimeout(10_000);
  const other = await person();
  const list = page.getByRole("region", { name: words.list });
  const panel = list.locator("[data-slot=service-panel]");
  const rows = list.locator("li");
  const messages = page.locator('[data-sonner-toast]:not([data-removed="true"])');
  const message = (text, name) => messages.filter({ hasText: text }).filter({ hasText: name });
  const button = (name) => panel.getByRole("button", { name, exact: true });
  const network = (on) => page.context().setOffline(!on);
  let V;

  const call = async (method, route, body) => {
    const res = await other.context().request.fetch(`${WEB}${route}`, {
      method,
      headers: { origin: WEB, ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }) },
      ...(body && { data: body }),
    });
    const json = await res.json().catch(() => null);
    need(res.ok(), `${method} ${route}: ${res.status()} ${JSON.stringify(json)}`);
    return json;
  };
  const ids = {};
  const stored = async (name) => {
    const r = await call("GET", `${V}/reservations/${ids[name]}`);
    answer(`GET ${name}`, { status: r.status, version: r.version, tables: r.tables });
    return r;
  };

  const back = async () => {
    if (await panel.isVisible()) await button(words.back).tap();
  };
  const open = async (name) => {
    await back();
    await rows.filter({ hasText: name }).getByRole("button", { name }).first().tap();
    await panel.getByRole("heading", { name }).waitFor();
  };
  const tap = async (locator) => {
    await show(locator);
    await locator.tap();
  };
  /** The mark is said to be unknown, by its message and by its panel, and nothing says that it failed. */
  const unknown = async (name) => {
    await message(words.unsure, name).waitFor();
    await message(words.unsure, name).getByRole("button", { name: words.again }).waitFor();
    await panel.getByText(words.unsure).waitFor();
    need((await messages.filter({ hasText: words.failed }).count()) === 0, "a message says that it failed");
  };
  /** No message, panel or row is left in doubt, and no button is left grey. */
  const settled = async (name) => {
    await message(words.unsure, name).waitFor({ state: "detached" });
    await back();
    need((await rows.filter({ hasText: name }).getByText(words.badge).count()) === 0, `${name} is still marked`);
  };

  await step("a restaurant with three parties at their tables and two to arrive", async () => {
    const venue = await ownVenue(page, `wifi-${mode}`, {
      tables: [1, 2, 3, 4, 5].map((n) => ({ id: `t${n}`, name: `M${n}`, seats: 2, x: 40 + n * 120, y: 80 })),
      // All day: it books and seats at the time of the walk.
      services: [{ name: "sala", openStart: "05:00", openEnd: "05:00" }],
    });
    V = venue.V;
    const signIn = await other.context().request.post(`${WEB}/api/auth/sign-in/email`, {
      headers: { origin: WEB },
      data: { email: venue.email, password: PASSWORD },
    });
    need(signIn.ok(), `sign in of the other device: ${signIn.status()}`);
    for (const [name, table] of [[LEAVES, "t1"], [STAYS, "t2"]]) {
      ids[name] = (await call("POST", `${V}/reservations/walk-in`, { partySize: 2, tables: [table], guest: { name } })).id;
    }
    // The quarter just begun: a booking can be a no-show from its hour on.
    const time = new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" }).format(Math.floor(Date.now() / 900_000) * 900_000);
    const { night } = { night: (await call("GET", `${V}/reservations/${ids[LEAVES]}`)).serviceDate };
    const date = time < "05:00" ? new Date(Date.parse(night) + 86_400_000).toISOString().slice(0, 10) : night;
    for (const [name, table] of [[COMES, "t3"], [MOVES, "t4"]]) {
      ids[name] = (await call("POST", `${V}/reservations`, { date, time, partySize: 2, tables: [table], guest: { name } })).id;
    }
    if (locale === "en") {
      await page.addInitScript(() => {
        if (!localStorage.getItem("opencovers-ui")) localStorage.setItem("opencovers-ui", JSON.stringify({ state: { locale: "en" }, version: 0 }));
      });
    }
    await page.goto(`${WEB}/?view=service`);
    await list.getByRole("button", { name: words.all, exact: true }).tap();
    await rows.filter({ hasText: MOVES }).waitFor();
    // The dialog that changes a table needs the list of them, read while there is network.
    await open(MOVES);
    await tap(button(words.changeTable));
    await page.getByRole("dialog").getByRole("button", { name: /M5/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await back();
  });

  // What is stored before each case, read outside its step: a step that reads keeps the answer as proof, and no picture.
  let before = await stored(LEAVES);
  await step("without network, a party marked as attended says it is not known if it was saved", async () => {
    await open(LEAVES);
    await network(false);
    await tap(button(words.attended));
    await unknown(LEAVES);
    need(await button(words.attended).isEnabled(), "its button is left grey");
  });
  await step("its row says so too, and another table can be touched", async () => {
    await back();
    await show(rows.filter({ hasText: LEAVES }).getByText(words.badge));
    await open(STAYS);
    need(await button(words.attended).isEnabled(), "the button of another table is grey");
    need(await button(words.changeTable).isEnabled(), "the other actions of another table are grey");
  });
  await step("sending again without network writes nothing", async () => {
    await open(LEAVES);
    await tap(button(words.again));
    await unknown(LEAVES);
    const now = await stored(LEAVES);
    need(now.status === "seated" && now.version === before.version, `the server says ${now.status} v${now.version}`);
  });
  await step("when the network returns nothing is sent by itself", async () => {
    await network(true);
    await page.waitForTimeout(LOOKED_MS);
    const now = await stored(LEAVES);
    need(now.status === "seated" && now.version === before.version, `the server says ${now.status} v${now.version}`);
    await unknown(LEAVES);
    need(await button(words.attended).isEnabled(), "its button is left grey");
  });
  await step("sending again saves it once, and nothing is left in doubt", async () => {
    await tap(button(words.again));
    // The doubt leaves the screen while it is being sent again: only this says that the server has answered.
    await messages.filter({ hasText: words.attendedSaved }).waitFor();
    await settled(LEAVES);
    const now = await stored(LEAVES);
    need(now.status === "attended" && now.version === before.version + 1, `the server says ${now.status} v${now.version}`);
  });

  before = await stored(STAYS);
  await step("an answer that got lost is confirmed, and its message goes away by itself", async () => {
    await open(STAYS);
    await page.route((url) => url.pathname.endsWith("/status"), async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    }, { times: 1 });
    await tap(button(words.attended));
    await message(words.unsure, STAYS).waitFor();
    await message(words.confirmed, STAYS).waitFor({ timeout: LOOKED_MS });
    await settled(STAYS);
    const now = await stored(STAYS);
    need(now.status === "attended" && now.version === before.version + 1, `the server says ${now.status} v${now.version}`);
  });

  await step("a table that is another party's by the time the network returns is left alone", async () => {
    await open(COMES);
    await network(false);
    await tap(button(words.seat));
    await unknown(COMES);
    // Meanwhile, on another device: the party did not come, and somebody else sits at its table.
    await call("POST", `${V}/reservations/${ids[COMES]}/status`, { status: "no_show" });
    ids[TAKES] = (await call("POST", `${V}/reservations/walk-in`, { partySize: 2, tables: ["t3"], guest: { name: TAKES } })).id;
    before = await stored(COMES);
    await network(true);
    await message(words.taken, COMES).waitFor({ timeout: LOOKED_MS });
    await message(words.unsure, COMES).waitFor({ state: "detached" });
    await show(message(words.taken, COMES));
    // Neither a message nor the panel offers to send it again, once the old one has faded out.
    await page.getByRole("button", { name: words.again }).first().waitFor({ state: "detached" });
    const now = await stored(COMES);
    need(now.status === "no_show" && now.version === before.version, `the server says ${now.status} v${now.version}`);
    need((await stored(TAKES)).status === "seated", "the other party is not at the table");
    await message(words.taken, COMES).getByRole("button").first().tap();
  });

  before = await stored(MOVES);
  await step("without network, a change of table says the same, and is saved once when sent again", async () => {
    await open(MOVES);
    await network(false);
    await tap(button(words.changeTable));
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /M4/ }).tap();
    await dialog.getByRole("button", { name: /M5/ }).tap();
    await dialog.getByRole("button", { name: words.saveTables }).tap();
    await dialog.waitFor({ state: "detached" });
    await unknown(MOVES);
    await network(true);
    await tap(button(words.again));
    await messages.filter({ hasText: words.tablesSaved }).waitFor();
    await settled(MOVES);
    const now = await stored(MOVES);
    need(now.tables.join() === "t5" && now.version === before.version + 1, `the server says ${now.tables} v${now.version}`);
  });

  await step("without network, a change of the note does not say that it failed", async () => {
    await open(MOVES);
    await network(false);
    await tap(button(words.edit));
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(words.note, { exact: true }).fill("junto a la ventana");
    await dialog.getByRole("button", { name: words.save, exact: true }).tap();
    await message(words.unsure, MOVES).waitFor();
    need((await messages.filter({ hasText: words.failed }).count()) === 0, "a message says that it failed");
    await dialog.getByRole("button", { name: words.cancel, exact: true }).tap();
    await network(true);
    await message(words.unsure, MOVES).getByRole("button").first().tap();
  });

  before = await stored(MOVES);
  await step("without network, a no-show closes its question and says the same", async () => {
    await page.reload();
    await list.getByRole("button", { name: words.all, exact: true }).tap();
    await open(MOVES);
    await network(false);
    await tap(button(words.noShow));
    const confirm = page.getByRole("dialog").getByRole("button", { name: words.confirmNoShow, exact: true });
    await confirm.waitFor();
    // As long as a person takes to read the question: a touch before that need not be taken.
    await page.waitForTimeout(600);
    await confirm.tap();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await unknown(MOVES);
    await network(true);
    await tap(button(words.again));
    await messages.filter({ hasText: words.noShowSaved }).waitFor();
    await message(words.unsure, MOVES).waitFor({ state: "detached" });
    const now = await stored(MOVES);
    need(now.status === "no_show" && now.version === before.version + 1, `the server says ${now.status} v${now.version}`);
  });

  const FIXED = `Prueba corregida ${RUN}`;
  const PHONE = `+346003${String(Date.now()).slice(-5)}`;
  const dialog = page.getByRole("dialog");
  const saveIt = dialog.getByRole("button", { name: words.save, exact: true });
  const keys = [];
  page.on("request", (r) => new URL(r.url()).pathname.endsWith("/modify") && keys.push(r.headers()["idempotency-key"]));
  const corrected = (r) => r.guest.name === FIXED && r.guest.contact === PHONE;
  before = await stored(TAKES);
  // It offers to undo for 10 seconds, over the corner where the dialog has its buttons.
  await messages.filter({ hasText: words.noShowSaved }).getByRole("button").first().tap();
  await step("without network, a corrected name and contact says it is not known if it was saved, and keeps what was typed", async () => {
    await open(TAKES);
    await network(false);
    await tap(button(words.edit));
    await dialog.getByLabel(words.name, { exact: true }).fill(FIXED);
    await dialog.getByLabel(words.contact, { exact: true }).fill(PHONE);
    await saveIt.tap();
    await message(words.unsure, TAKES).waitFor();
    need((await messages.filter({ hasText: words.failed }).count()) === 0, "a message says that it failed");
    need((await dialog.getByLabel(words.contact, { exact: true }).inputValue()) === PHONE, "what was typed is gone");
    await show(message(words.unsure, TAKES));
    await message(words.unsure, TAKES).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await show(saveIt);
    const covered = await saveIt.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const at = [0.1, 0.5, 0.9].flatMap((i) => [0.1, 0.5, 0.9].map((j) => [i, j]));
      return at.filter(([i, j]) => !el.contains(document.elementFromPoint(x + width * i, y + height * j)));
    });
    need(covered.length === 0, `the message covers the button to save again at ${covered.length} points of 9`);
  });
  await step("when the network returns the correction is not sent by itself", async () => {
    await network(true);
    await page.waitForTimeout(LOOKED_MS);
    const now = await stored(TAKES);
    need(now.version === before.version && now.guest.name === TAKES, `the server says ${now.guest.name} v${now.version}`);
    need(keys.length === 1, `${keys.length} writes left the screen`);
    await message(words.unsure, TAKES).waitFor();
  });
  await step("saved again with its answer lost, it is still not known", async () => {
    await page.route((url) => url.pathname.endsWith("/modify"), async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    }, { times: 1 });
    await Promise.all([page.waitForEvent("requestfailed", (r) => r.url().endsWith("/modify")), saveIt.tap()]);
    await message(words.unsure, TAKES).waitFor();
    const now = await stored(TAKES);
    need(corrected(now) && now.version === before.version + 1, `the server says ${now.guest.name} v${now.version}`);
  });
  await step("saved once more it is the same write, and the screen says what is stored", async () => {
    await saveIt.tap();
    await message(words.editSaved, FIXED).waitFor();
    await dialog.waitFor({ state: "detached" });
    await message(words.unsure, TAKES).waitFor({ state: "detached" });
    await panel.getByRole("heading", { name: FIXED }).waitFor();
    const now = await stored(TAKES);
    need(corrected(now) && now.version === before.version + 1, `the server says ${now.guest.name} v${now.version}`);
    need(keys.length === 3 && new Set(keys).size === 1, `${keys.length} writes under ${new Set(keys).size} keys`);
  });
  log(`     ${mode}: done`);
}, { viewport, signIn: false });
