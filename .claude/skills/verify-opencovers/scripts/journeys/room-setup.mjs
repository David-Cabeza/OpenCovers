// Settings > Dining room, by finger, in a new restaurant. `node room-setup.mjs [tablet|phone]`: tables, services and the
// floor plan on a tablet, or the plan alone on a phone, which does not fit and scrolls. Each change, and each refusal, is
// read back from the server.
import { run, WEB } from "../harness.mjs";
import { need, ownVenue, show } from "../own-venue.mjs";

// A table that is dropped goes to the nearest line of the plan, and there is one every 8 pixels.
const SNAP = 8;
const pass = process.argv[2] ?? "tablet";
const viewport = { tablet: { width: 1180, height: 820 }, phone: { width: 390, height: 844 } }[pass];
if (!viewport) throw new Error(`unknown pass ${pass}`);

await run(`room-setup-${pass}`, async ({ page, step, get, read, finger, center, reply }) => {
  page.setDefaultTimeout(15_000);
  const dialog = page.getByRole("dialog");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const submit = dialog.locator("button[type=submit]");
  const saved = async () => {
    await submit.tap();
    await dialog.waitFor({ state: "detached" });
    await reload();
  };
  const reload = async () => {
    await page.reload();
    await page.getByRole("heading", { name: "Plano de sala" }).waitFor();
  };
  let V;
  const tables = async () => (await read(`${V}/tables`)).tables;
  const table = async (id) => (await tables()).find((t) => t.id === id);
  /** Where a table is now, for a step whose proof is the screen. */
  const placeOf = async (id) => (await get(`${V}/tables`)).tables.find((t) => t.id === id);
  const service = async (name) => (await read(`${V}/services`)).services.find((s) => s.name === name);
  const element = async () => (await read(`${V}/floor-items`)).items;
  /** Drags by finger and waits for the server to take it. */
  const drag = async (locator, x, y) => {
    await show(locator);
    const from = await center(locator);
    const answered = page.waitForResponse((r) => r.request().method() === "PATCH");
    await finger(from, { x: from.x + x, y: from.y + y });
    need((await answered).ok(), "the server refused it");
  };
  const add = async ({ id, name, seats, zone, shape }) => {
    await button("Añadir mesa").tap();
    await dialog.getByLabel("ID").fill(id);
    await dialog.getByLabel("Nombre").fill(name);
    await dialog.getByLabel("Plazas").fill(String(seats));
    await dialog.getByLabel("Forma").selectOption({ label: shape });
    await dialog.getByLabel("Zona").fill(zone);
  };

  const on = (id) => page.locator(`[data-object='${id}']`);

  const tablet = async () => {
    await step("the room of a new restaurant is empty", async () => {
      ({ V } = await ownVenue(page, "sala"));
      await page.goto(`${WEB}/?section=room`);
      await page.getByText("Aún no hay mesas.").waitFor();
      await page.getByText("Aún no hay servicios.").waitFor();
    });
    await step("a table with a wrong id and no seats is not saved", async () => {
      await add({ id: "mesa ñ", name: "Mesa A", seats: 0, zone: "Sala", shape: "Rectangular" });
      await submit.tap();
      await dialog.getByText("Las plazas deben ser un número entero del 1 al 200.").waitFor();
      await dialog.getByText("Usa como máximo 64 caracteres").waitFor();
    });
    await step("the server has no table", async () => {
      need((await tables()).length === 0, "it was saved");
    });
    await step("add two tables, each in a zone", async () => {
      await dialog.getByLabel("ID").fill("a");
      await dialog.getByLabel("Plazas").fill("4");
      await saved();
      await add({ id: "b", name: "Terraza B", seats: 2, zone: "Terraza", shape: "Redonda" });
      await saved();
      await button("Editar Terraza B").waitFor();
    });
    await step("the server has both", async () => {
      const [a, b] = [await table("a"), await table("b")];
      need(a.name === "Mesa A" && a.seats === 4 && a.zone === "Sala" && a.shape === "rectangle", "not the first as typed");
      need(b.name === "Terraza B" && b.seats === 2 && b.zone === "Terraza" && b.shape === "round", "not the second as typed");
    });
    await step("change a table", async () => {
      await button("Editar Mesa A").tap();
      need(await dialog.getByLabel("ID").isDisabled(), "the id can be changed");
      await dialog.getByLabel("Nombre").fill("Mesa grande");
      await dialog.getByLabel("Plazas").fill("8");
      await saved();
      await button("Editar Mesa grande").waitFor();
    });
    await step("the server has the change", async () => {
      const a = await table("a");
      need(a.name === "Mesa grande" && a.seats === 8, `${a.name}, ${a.seats} seats`);
      need(a.zone === "Sala" && a.shape === "rectangle", `what nobody changed is now ${a.zone}, ${a.shape}`);
    });

    await step("a service with no days is not saved", async () => {
      await button("Añadir servicio").tap();
      await dialog.getByLabel("Nombre").fill("cena");
      await dialog.getByLabel("Abre").fill("20:00");
      await dialog.getByLabel("Cierra").fill("23:30");
      for (const day of await dialog.locator("label:has(input[type=checkbox])").all()) await day.tap();
      await submit.tap();
      await dialog.getByText("Elige al menos un día.").waitFor();
    });
    await step("the server has no service", async () => {
      need((await read(`${V}/services`)).services.length === 0, "it was saved");
    });
    await step("add it for Friday and Saturday", async () => {
      for (const day of ["Viernes", "Sábado"]) await dialog.locator("label").filter({ has: page.getByLabel(day, { exact: true }) }).tap();
      await saved();
      await button("Editar cena").waitFor();
    });
    await step("the server has the service", async () => {
      const s = await service("cena");
      need(s.openStart === "20:00" && s.openEnd === "23:30" && s.days.join() === "5,6", `${s.openStart}-${s.openEnd}, days ${s.days}`);
    });
    await step("change its hours", async () => {
      await button("Editar cena").tap();
      await dialog.getByLabel("Cierra").fill("23:00");
      await saved();
      await page.getByText("20:00–23:00").waitFor();
    });
    await step("the server has the new hours, and the same days", async () => {
      const s = await service("cena");
      need(s.openEnd === "23:00" && s.days.join() === "5,6", `closes ${s.openEnd}, days ${s.days}`);
    });

    let before;
    const moved = async (id, from) => {
      const now = await table(id);
      need(now.posX > from.posX && now.posY > from.posY, `${id} from ${from.posX},${from.posY} to ${now.posX},${now.posY}`);
    };
    await step("drag both tables apart: new ones start in the same corner", async () => {
      before = { a: await placeOf("a"), b: await placeOf("b") };
      await drag(on("table:b"), 400, 40);
      await drag(on("table:a"), 160, 120);
    });
    await step("the server has both where they were left", async () => {
      for (const id of ["a", "b"]) await moved(id, before[id]);
    });
    await step("it stays there after a reload", async () => {
      await show(on("table:a"));
      const place = async () => on("table:a").evaluate((el) => `${el.style.left} ${el.style.top}`);
      const left = await place();
      await reload();
      await show(on("table:a"));
      need((await place()) === left, `drawn at ${await place()}, left at ${left}`);
    });
    await step("the arrow keys move it too", async () => {
      before = await placeOf("a");
      const answered = page.waitForResponse((r) => r.request().method() === "PATCH");
      await on("table:a").press("ArrowRight");
      need((await answered).ok(), "the server refused it");
    });
    await step("the server has it further to the right", async () => {
      const after = await table("a");
      need(after.posX > before.posX && after.posY === before.posY, `from ${before.posX},${before.posY} to ${after.posX},${after.posY}`);
    });

    let bar;
    await step("add a bar to the plan", async () => {
      await page.getByRole("combobox", { name: "Añadir elemento" }).tap();
      await page.getByRole("option", { name: "Barra", exact: true }).tap();
      // The page does not scroll until the list has closed.
      await page.getByRole("listbox").waitFor({ state: "detached" });
      await page.locator("body[data-scroll-locked]").waitFor({ state: "detached" });
      await page.locator("[data-item-id]").waitFor();
      await show(page.locator("[data-item-id]"));
    });
    await step("the server has the bar", async () => {
      [bar] = await element();
      need(bar?.type === "bar", "it has none");
    });
    await step("move it, turn it and make it longer", async () => {
      await drag(on(`item:${bar.id}`), 80, 200);
      await show(on(`item:${bar.id}`));
      await drag(on(`item:${bar.id}`).getByTitle("Cambiar tamaño"), 64, 24);
      const turned = page.waitForResponse((r) => r.request().method() === "PATCH");
      await button("Girar Barra").tap();
      need((await turned).ok(), "the server refused it");
      await reload();
      await show(on(`item:${bar.id}`));
    });
    await step("the server has it moved, turned and longer", async () => {
      const [now] = await element();
      need(now.posX > bar.posX && now.posY > bar.posY, `from ${bar.posX},${bar.posY} to ${now.posX},${now.posY}`);
      need(now.width > bar.width && now.height > bar.height, `${bar.width}x${bar.height} to ${now.width}x${now.height}`);
      need(now.rotation === (bar.rotation + 90) % 360, `turned to ${now.rotation}`);
    });

    await step("a zone shows its own tables", async () => {
      await page.getByRole("group", { name: "Zona", exact: true }).getByRole("button", { name: /^Terraza/ }).tap();
      await on("table:a").waitFor({ state: "detached" });
      await show(on("table:b"));
    });
    await step("take the bar off the plan, after being asked", async () => {
      await page.getByRole("group", { name: "Zona", exact: true }).getByRole("button", { name: /^Todas/ }).tap();
      await show(on(`item:${bar.id}`));
      await button("Eliminar Barra").tap();
      await reply(dialog.getByRole("button", { name: "Eliminar", exact: true }));
      await dialog.waitFor({ state: "detached" });
      await on(`item:${bar.id}`).waitFor({ state: "detached" });
    });
    await step("the server has no bar", async () => {
      need((await element()).length === 0, "it is still there");
    });
  };

  const phone = async () => {
    const frame = page.getByTestId("floor-frame");
    const scrolled = () => frame.evaluate((el) => el.scrollLeft);
    let before;
    await step("open the plan of a room that is wider than the phone", async () => {
      ({ V } = await ownVenue(page, "movil", {
        tables: [
          { id: "a", name: "Mesa A", seats: 4, zone: "Sala", shape: "square", x: 48, y: 48 },
          { id: "m", name: "Mesa M", seats: 4, zone: "Sala", shape: "square", x: 560, y: 160 },
          { id: "z", name: "Mesa Z", seats: 4, zone: "Sala", shape: "square", x: 720, y: 48 },
        ],
      }));
      await page.goto(`${WEB}/?section=room`);
      await show(frame);
      await page.getByText("Desliza para ver el resto").waitFor();
      need((await scrolled()) === 0, "it does not start at its left edge");
    });
    await step("slide it by finger to the table at the other end", async () => {
      const floor = await center(frame);
      for (let i = 0; i < 4; i++) await finger({ x: floor.x + 150, y: floor.y + 40 }, { x: floor.x - 150, y: floor.y + 40 });
      const [z, seen] = [await on("table:z").boundingBox(), await frame.boundingBox()];
      need(z.x >= seen.x && z.x + z.width <= seen.x + seen.width, `the table is at ${z.x}, and the plan shows ${seen.x} to ${seen.x + seen.width}`);
    });
    await step("the server has no table moved by that", async () => {
      need((await tables()).map((t) => `${t.id} ${t.posX},${t.posY}`).sort().join() === "a 48,48,m 560,160,z 720,48", "a table moved");
    });
    await step("drag a table there", async () => {
      before = await placeOf("m");
      await drag(on("table:m"), 80, 40);
    });
    await step("the server has it moved as far as the finger: the plan did not slide under it", async () => {
      const m = await table("m");
      const [x, y] = [m.posX - before.posX, m.posY - before.posY];
      need(Math.abs(x - 80) <= SNAP && Math.abs(y - 40) <= SNAP, `it moved ${x},${y}`);
    });
    await step("see the whole plan at once", async () => {
      await button("Ver todo").tap();
      await page.getByText(/^Plano completo, al \d+ %$/).waitFor();
      need(await frame.evaluate((el) => el.scrollWidth <= el.clientWidth), "it still scrolls");
    });
  };

  await { tablet, phone }[pass]();
}, { signIn: false, viewport });
