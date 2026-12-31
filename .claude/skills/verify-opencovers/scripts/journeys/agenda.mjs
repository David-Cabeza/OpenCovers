// The agenda on a tablet: what happens to a booking after it is made. Its note, its time, its table, its history, moved to
// today to be seated and attended, a no-show and a cancellation, which warns when the party is seated. A wrong touch on
// each of the three marks is undone, and one is refused because the table was given away. Each result is read back from
// the server.
import { run, WEB } from "../harness.mjs";

const RUN = Date.now().toString(36).slice(-4);
// No guest is called "mesa": with a run of 3xxx, "Prueba mesa 3xxx" also reads as the table "Mesa 3".
const [MAIN, ABSENT, GONE, OTHER] = ["cambios", "ausente", "baja", "otra"].map((what) => `Prueba ${what} ${RUN}`);
// Past what the other journeys and the seed's own nights use.
const ahead = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
// The night running at the demo venue, whose day changes at 05:00 in Madrid.
const tonight = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(Date.now() - 5 * 3_600_000);
// The quarter just begun: a booking can be a no-show from its hour on.
const lastQuarter = () => new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" }).format(Math.floor(Date.now() / 900_000) * 900_000);
let night = ahead;
// The end of a range is not in it.
const nextDay = (day) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("agenda", async ({ page, step, log, get, read, twice, center, reply, undo }) => {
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

  await step("make two bookings", async () => {
    for (const name of [MAIN, GONE]) {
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

  // A booking of tomorrow taken wrong on the phone, corrected on one. It is cancelled after, out of the other walks' way.
  const tomorrow = nextDay(tonight);
  const [TYPO, FIXED] = [`Prueba mal apuntada ${RUN}`, `Prueba corregida ${RUN}`];
  const digits = String(Date.now()).slice(-5);
  const [WRONG, RIGHT] = [`+346001${digits}`, `+346002${digits}`];
  const ofTomorrow = async () => (await get(`${V}/agenda?night=${tomorrow}`)).reservations;
  const records = async () => (await get(`${V}/guests?limit=100`)).guests;
  let typo, othersBefore, recordsBefore;

  await step("take down a name and a phone wrong, for tomorrow", async () => {
    await page.goto(`${WEB}/?view=agenda&date=${tomorrow}`);
    await page.getByRole("button", { name: "Nueva reserva", exact: true }).tap();
    await dialog.getByLabel("Nombre del cliente").fill(TYPO);
    await dialog.getByLabel("Contacto").fill(WRONG);
    await dialog.getByRole("button", { name: "Crear reserva" }).tap();
    await dialog.waitFor({ state: "detached" });
    await row(TYPO).waitFor();
    const all = await ofTomorrow();
    typo = all.find((r) => r.guest.name === TYPO);
    need(typo.guest.guestId, "the number typed wrong has no record to clear");
    othersBefore = JSON.stringify(all.filter((r) => r.id !== typo.id));
    recordsBefore = JSON.stringify((await records()).filter((g) => g.id !== typo.guest.guestId));
  });

  const size = page.viewportSize();
  await step("correct both from the booking's details, at a phone's size", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await menu(TYPO, "Editar detalles");
    await dialog.getByLabel("Nombre del cliente").fill(FIXED);
    await dialog.getByLabel("Contacto", { exact: true }).fill(RIGHT);
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  });
  await step("save it, and the row reads the new ones", async () => {
    await dialog.locator("button[type=submit]").tap();
    await dialog.waitFor({ state: "detached" });
    await reload(FIXED);
    await row(FIXED).getByText(RIGHT).waitFor();
    await page.setViewportSize(size);
  });
  await step("the server has them, and no other booking or guest record changed", async () => {
    const all = await ofTomorrow();
    const found = all.find((r) => r.id === typo.id);
    need(found.guest.name === FIXED && found.guest.contact === RIGHT, `correction: ${JSON.stringify(found.guest)}`);
    need(found.time === typo.time && found.partySize === typo.partySize && found.tables.join() === typo.tables.join(), "the correction moved the booking");
    need(JSON.stringify(all.filter((r) => r.id !== typo.id)) === othersBefore, "another booking of tomorrow changed");
    const now = await records();
    need(JSON.stringify(now.filter((g) => g.id !== found.guest.guestId)) === recordsBefore, "another guest record changed");
    need(now.filter((g) => g.id === found.guest.guestId && g.phone === RIGHT && g.name === FIXED).length === 1, "no record holds the new phone");
    need(!now.some((g) => g.phone === WRONG), "a record still holds the wrong phone");
    await read(`${V}/reservations/${typo.id}`);
  });
  await step("cancel it, and go back to the night ahead", async () => {
    await menu(FIXED, "Cancelar");
    await reply(dialog.getByRole("button", { name: "Cancelar reserva" }));
    await dialog.waitFor({ state: "detached" });
    await page.goto(`${WEB}/?view=agenda&date=${night}`);
    await row(MAIN).waitFor();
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

  await step("a booking of a night ahead offers no way to seat it or to say that nobody came", async () => {
    await row(MAIN).getByRole("button", { name: new RegExp(`^Acciones de la reserva .*${MAIN}$`) }).tap();
    await page.getByRole("menuitem", { name: "Mover reserva", exact: true }).waitFor();
    for (const name of ["Sentar", "No se presentó"]) {
      need((await page.getByRole("menuitem", { name, exact: true }).count()) === 0, `the menu offers ${name}`);
    }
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
    // It was given its table for 04:45. A party seated there now, not yet a minute past its time, can be gone by then,
    // but the server refuses to seat this one today. Only then is it moved first, to the quarter in course, at a free
    // table. The plan also calls a table occupied when a booking only waits for it, and that one refuses nothing. A party
    // further past its time keeps its table, and nothing is moved for it.
    const { id, tables: given } = await booking(MAIN);
    const { tables } = await get(`${V}/floor`);
    const there = tables.find((t) => given.includes(t.id) && t.occupied && t.reservationId !== id && t.overdueMinutes == null);
    if (there && (await get(`${V}/reservations/${there.reservationId}`)).status === "seated") {
      await menu(MAIN, "Mover reserva");
      await dialog.getByRole("radio", { name: new RegExp(`^${lastQuarter()}`) }).check({ force: true });
      await dialog.getByRole("button", { name: "Mover reserva", exact: true }).tap();
      await dialog.waitFor({ state: "detached" });
      await reload();
    }
    await menu(MAIN, "Sentar");
    await row(MAIN).getByText("Sentada").waitFor();
    await reload();
    await row(MAIN).getByText("Sentada").waitFor();
  });
  await step("the server says it is seated", async () => {
    await saved(MAIN, "seat", (r) => r.status === "seated");
  });
  await step("a wrong touch: undo it from the row's menu, with the message gone", async () => {
    before = await booking(MAIN);
    await menu(MAIN, "Deshacer «Sentada»");
    await page.getByText("Deshecho: vuelve a estar reservada.").waitFor();
    await row(MAIN).getByText("Reservada").waitFor();
  });
  await step("the server has it booked at the same table", async () => {
    await saved(MAIN, "undo seat", (r) => r.status === "booked" && r.tables.join() === before.tables.join() && r.time === before.time);
  });
  await step("seat it again and mark it attended by mistake", async () => {
    await menu(MAIN, "Sentar");
    await row(MAIN).getByText("Sentada").waitFor();
    await menu(MAIN, "Marcar como atendida");
    await row(MAIN).getByText("Atendida").waitFor();
    await undo();
    await page.getByText("Deshecho: vuelve a estar sentada.").waitFor();
    await row(MAIN).getByText("Sentada").waitFor();
  });
  await step("the server has it seated at the same table", async () => {
    await saved(MAIN, "undo attended", (r) => r.status === "seated" && r.tables.join() === before.tables.join());
  });
  const answers = ["Dejar sentada", "Cancelar reserva", "Marcar como atendida"];
  // For its screenshot: a dialog fades in.
  const still = () => dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await step("cancelling a seated party says that the visit stops counting", async () => {
    before = await booking(MAIN);
    await menu(MAIN, "Cancelar");
    await page.getByRole("dialog", { name: "¿Cancelar a un grupo que ya está sentado?" }).waitFor();
    await dialog.getByText("Si cancelas, esta visita deja de contar, como si no hubieran venido, y no se puede deshacer.").waitFor();
    await still();
  });
  const tablet = page.viewportSize();
  await step("the same question fits a phone, with its three answers", async () => {
    const phone = { width: 390, height: 844 };
    await page.setViewportSize(phone);
    await still();
    for (const name of answers) {
      const box = await dialog.getByRole("button", { name, exact: true }).boundingBox();
      need(box.x >= 0 && box.x + box.width <= phone.width && box.y >= 0 && box.y + box.height <= phone.height, `${name} is off the phone: ${JSON.stringify(box)}`);
    }
  });
  await step("with a keyboard it starts on the answer that changes nothing", async () => {
    await page.setViewportSize(tablet);
    for (const name of answers) {
      const focused = await page.evaluate(() => document.activeElement?.textContent);
      need(focused === name, `the focus is on "${focused}", not on "${name}"`);
      await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    need(await page.evaluate((id) => document.activeElement?.getAttribute("data-row-actions") === id, before.id), "the focus did not go back to the row");
  });
  // The row goes where its "Cancelar" lies over each answer of the question, so the second tap lands on that answer.
  const over = async (name) => {
    await menu(MAIN, "Cancelar");
    await still();
    const under = await dialog.getByRole("button", { name, exact: true }).boundingBox();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    const item = page.getByRole("menuitem", { name: "Cancelar", exact: true });
    for (let tries = 0; tries < 6; tries++) {
      await row(MAIN).getByRole("button", { name: new RegExp(`^Acciones de la reserva .*${MAIN}$`) }).tap();
      const { y } = await center(item);
      const off = y - (under.y + under.height / 2);
      if (Math.abs(off) < under.height / 4) {
        const box = await item.boundingBox();
        const left = Math.max(box.x, under.x);
        const right = Math.min(box.x + box.width, under.x + under.width);
        need(right - left > 8, `the menu is not over "${name}"`);
        return { x: (left + right) / 2, y };
      }
      await page.keyboard.press("Escape");
      await item.waitFor({ state: "detached" });
      await page.evaluate((by) => scrollBy({ top: by, behavior: "instant" }), off);
    }
    throw new Error(`the menu does not come over "${name}"`);
  };
  for (const [size, screen, names] of [
    ["a phone", { width: 390, height: 844 }, ["Cancelar reserva", "Marcar como atendida", "Dejar sentada"]],
    // Wider ones have no answer under the menu.
    ["a small tablet", { width: 744, height: 1133 }, ["Marcar como atendida"]],
  ]) {
    await step(`on ${size}, a double tap on Cancelar answers nothing`, async () => {
      await page.setViewportSize(screen);
      // Room to bring the row to any height.
      await page.evaluate(() => { document.body.style.paddingBlock = "100vh"; });
      for (const name of names) {
        for (const gap of [120, 200, 300]) {
          await twice(await over(name), gap);
          await page.waitForTimeout(400);
          const { status, version } = await get(`${V}/reservations/${before.id}`);
          need(status === "seated" && version === before.version, `over "${name}", ${gap} ms: the server says ${status}`);
          need(await dialog.isVisible(), `over "${name}", ${gap} ms: the question is gone`);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
        }
      }
      await menu(MAIN, "Cancelar");
      await still();
    });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  }
  await page.setViewportSize(tablet);
  await reload();
  await step("the server still has it seated", async () => {
    await saved(MAIN, "keep seated", (r) => r.status === "seated" && r.version === before.version);
  });
  await step("mark it attended from that question", async () => {
    await menu(MAIN, "Cancelar");
    await reply(dialog.getByRole("button", { name: "Marcar como atendida" }));
    await dialog.waitFor({ state: "detached" });
    await row(MAIN).getByText("Atendida").waitFor();
    await reload();
    await row(MAIN).getByText("Atendida").waitFor();
  });
  await step("the server says it was attended", async () => {
    await saved(MAIN, "attended", (r) => r.status === "attended");
  });

  await step("make a booking whose hour has come", async () => {
    await page.getByRole("button", { name: "Nueva reserva", exact: true }).tap();
    await dialog.getByLabel("Nombre del cliente").fill(ABSENT);
    await dialog.getByLabel("Hora").fill(lastQuarter());
    await dialog.getByRole("button", { name: "Crear reserva" }).tap();
    await dialog.waitFor({ state: "detached" });
    await row(ABSENT).waitFor();
    before = await booking(ABSENT);
    need(before.tables.length > 0, "the booking has no table to give back");
  });
  await step("a no-show asks first, and waiting changes nothing", async () => {
    await menu(ABSENT, "No se presentó");
    await dialog.getByText(`a nombre de ${ABSENT}. Su mesa queda libre y se podrá volver a dar.`).waitFor();
    await reply(dialog.getByRole("button", { name: "Seguir esperando" }));
    await dialog.waitFor({ state: "detached" });
    await saved(ABSENT, "keep waiting", (r) => r.status === "booked" && r.version === before.version);
  });
  const absent = async () => {
    await menu(ABSENT, "No se presentó");
    await reply(dialog.getByRole("button", { name: "No se presentó" }));
    await dialog.waitFor({ state: "detached" });
    await row(ABSENT).getByText("No se presentó").waitFor();
  };
  await step("mark it a no-show", absent);
  await step("the server says nobody came", async () => {
    await saved(ABSENT, "no-show", (r) => r.status === "no_show");
  });
  await step("they walk in later: undo it from the row's menu", async () => {
    await reload(ABSENT);
    await menu(ABSENT, "Deshacer «No se presentó»");
    await page.getByText("Deshecho: vuelve a estar reservada.").waitFor();
    await row(ABSENT).getByText("Reservada").waitFor();
  });
  await step("the server has it booked at the same table again", async () => {
    await saved(ABSENT, "undo no-show", (r) => r.status === "booked" && r.tables.join() === before.tables.join() && r.time === before.time);
  });
  await step("its history tells both", async () => {
    await menu(ABSENT, "Ver traza");
    const events = dialog.getByRole("list", { name: "Eventos" });
    await events.getByText("Marcada como no se presentó").waitFor();
    await events.getByText("Deshecho: vuelve a estar reservada").waitFor();
    await dialog.getByRole("button", { name: "Cerrar" }).first().tap();
    await dialog.waitFor({ state: "detached" });
  });
  await step("a no-show whose table was given away cannot be undone, and says so", async () => {
    await absent();
    const { status, body } = await page.evaluate(async ({ url, booking }) => {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(booking) });
      return { status: res.status, body: await res.text() };
    }, { url: `${V}/reservations`, booking: { date: before.date, time: before.time, partySize: before.partySize, guest: { name: OTHER }, tables: before.tables } });
    need(status < 300, `giving the table away: ${status} ${body}`);
    await undo();
    await page.getByText(`No se puede deshacer: la mesa de ${ABSENT} ya está dada a otra reserva. ${ABSENT} sigue como «No se presentó».`).waitFor();
  });
  await step("the server still says nobody came", async () => {
    await saved(ABSENT, "undo refused", (r) => r.status === "no_show");
  });

  await step("cancel a seated party all the same", async () => {
    await reload(OTHER);
    await menu(OTHER, "Sentar");
    await row(OTHER).getByText("Sentada").waitFor();
    await menu(OTHER, "Cancelar");
    await reply(dialog.getByRole("button", { name: "Cancelar reserva" }));
    await dialog.waitFor({ state: "detached" });
    await row(OTHER).getByText("Cancelada").waitFor();
  });
  await step("the server says it is cancelled, with nothing to undo", async () => {
    await saved(OTHER, "cancel seated", (r) => r.status === "cancelled" && r.undoTo === null);
  });

  await step("cancel the other one, after being asked", async () => {
    night = ahead;
    await page.goto(`${WEB}/?view=agenda&date=${night}`);
    await menu(GONE, "Cancelar");
    await reply(dialog.getByRole("button", { name: "Cancelar reserva" }));
    await dialog.waitFor({ state: "detached" });
    await reload(GONE);
    await row(GONE).getByText("Cancelada").waitFor();
  });
  await step("the server says it is cancelled", async () => {
    await saved(GONE, "cancel", (r) => r.status === "cancelled");
  });
});
