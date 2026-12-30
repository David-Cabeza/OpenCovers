// Settings > Dining room: what the dialog says about the bookings of a table or a service before removing it.
// `node removal.mjs [tablet|phone] [es|en]`. It adds its own tables and bookings and removes two of the tables.
import { clearOfTurn, run, WEB } from "../harness.mjs";

const [mode = "tablet", locale = "es"] = process.argv.slice(2);
const viewport = { tablet: { width: 1024, height: 768 }, phone: { width: 320, height: 568 } }[mode];
const say = {
  es: {
    remove: (name) => `Quitar ${name}`, removeTable: "Quitar mesa", keepTable: "Conservar mesa", keepService: "Conservar servicio",
    count: (n) => `${n} reservas activas usan esta mesa.`, one: "1 reserva activa usa esta mesa.", none: "Ninguna reserva activa usa esta mesa.",
    alone: (n) => (n === 1 ? "1 se queda sin mesa hasta que le asignes otra." : `${n} se quedan sin mesa hasta que les asignes otra.`),
    short: "1 conserva otra mesa, pero le faltan plazas.", keeps: "1 conserva otra mesa.", mark: "Faltan 4 plazas",
    counting: "Aún no sabemos cuántas son.", unknown: "No se han podido contar", again: "Volver a contar",
    service: /^\d+ reservas activas son de este servicio\.$/, range: (date) => `Comprobado desde hoy hasta el ${date}, no más allá.`,
  },
  en: {
    remove: (name) => `Remove ${name}`, removeTable: "Remove table", keepTable: "Keep table", keepService: "Keep service",
    count: (n) => `${n} active bookings use this table.`, one: "1 active booking uses this table.", none: "No active booking uses this table.",
    alone: (n) => (n === 1 ? "1 is left without a table until you assign another." : `${n} are left without a table until you assign another.`),
    short: "1 keeps another table, but is seats short.", keeps: "1 keeps another table.", mark: "4 seats short",
    counting: "We do not know yet how many there are.", unknown: "could not be counted", again: "Count again",
    service: /^\d+ active bookings are for this service\.$/, range: (date) => `Checked from today to ${date}, not beyond.`,
  },
}[locale];
if (!viewport || !say) throw new Error(`unknown mode ${mode} ${locale}`);
const need = (ok, message) => { if (!ok) throw new Error(message); };
const SEARCH = "**/reservations/search?**";

// The dialog says which night the count ends on, counted from tonight.
await clearOfTurn(55);
await run(`removal-${mode}-${locale}`, async ({ page, step, log, read, reply }) => {
  page.setDefaultTimeout(15_000);
  const api = (path, init) =>
    page.evaluate(async ([path, init]) => {
      const res = await fetch(path, init);
      return { status: res.status, body: await res.json().catch(() => null) };
    }, [path, init]);
  const post = async (path, body, headers = {}) => {
    const res = await api(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    need(res.status === 200, `${path} ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const V = `/v1/venues/${(await api("/v1/venues")).body.venues[0].id}`;
  const started = Date.now();
  const tag = started.toString(36).slice(-4).toUpperCase();
  // Counted from the start: the day can change between the booking and the reading.
  const day = (n) => new Date(started + n * 86_400_000).toISOString().slice(0, 10);
  const dialog = page.getByRole("dialog");
  const open = async (name) => {
    await page.getByRole("button", { name: say.remove(name), exact: true }).tap();
    await dialog.waitFor();
    // It zooms in, and would be measured smaller than it is.
    await page.waitForTimeout(300);
  };
  const close = async (label = say.keepTable) => {
    await reply(dialog.getByRole("button", { name: label }));
    await dialog.waitFor({ state: "detached" });
  };
  const buttons = async () => {
    const m = await page.evaluate(() => {
      const d = document.querySelector("[role=dialog]");
      const footer = [...d.querySelectorAll("[data-slot=dialog-footer] button")].map((b) => b.getBoundingClientRect());
      return { at: footer.map((b) => [b.x, b.y, b.width, b.height].map(Math.round)), top: d.getBoundingClientRect().top, wide: d.scrollWidth > d.clientWidth, height: innerHeight };
    });
    need(!m.wide, "the dialog scrolls sideways");
    need(m.top >= 0 && m.at.every(([, y, , h]) => y >= 0 && y + h <= m.height && h >= 44), `buttons off the screen or under 44 px: ${JSON.stringify(m)}`);
    return JSON.stringify(m.at);
  };
  let place = "";
  const still = async (what) => {
    const now = await buttons();
    log(`     ${what}: ${now}`);
    place ||= now;
    need(now === place, `the buttons moved: ${place} -> ${now}`);
  };
  const slow = () => page.route(SEARCH, async (route) => {
    await new Promise((done) => setTimeout(done, 400));
    await route.continue().catch(() => {});
  });
  const forget = async () => { await page.reload(); place = ""; };
  // A thousand nights after the one running at the restaurant, whose day changes at 05:00. The browser writes it, so that
  // the name of the month is the one the app gets.
  const lastNight = () =>
    page.evaluate((locale) => {
      const [date, time] = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short" }).format(Date.now()).split(" ");
      const [y, m, d] = date.split("-").map(Number);
      return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(y, m - 1, d + 1000 - (time < "05:00" ? 1 : 0)));
    }, locale);

  await step("tables and bookings to look at", async () => {
    for (const [id, seats] of [["A", 4], ["B", 4], ["C", 4], ["D", 4], ["E", 8], ["F", 2]]) {
      await post(`${V}/tables`, { id: `${tag}${id}`, name: `Unión ${tag}${id}`, seats, zone: "Sala" });
    }
    const book = (days, tables, partySize) => post(`${V}/reservations`, {
      date: day(days), time: "16:00", partySize,
      tables: tables.map((id) => tag + id), guest: { name: "Cliente Inventado" },
    }, { "Idempotency-Key": crypto.randomUUID() });
    await book(10, ["A", "B"], 8);
    await book(11, ["C", "D"], 8);
    await book(12, ["C", "E"], 8);
    for (const days of [13, 14, 20, 30, 60]) await book(days, ["C"], 4);
    await page.evaluate((locale) => {
      const kept = JSON.parse(localStorage.getItem("opencovers-ui") ?? '{"state":{},"version":0}');
      localStorage.setItem("opencovers-ui", JSON.stringify({ ...kept, state: { ...kept.state, locale } }));
    }, locale);
    await page.goto(`${WEB}/?view=setup&section=room`);
    await page.getByRole("button", { name: say.remove(`Unión ${tag}C`), exact: true }).waitFor();
  });

  await step("counting", async () => {
    await slow();
    await open(`Unión ${tag}C`);
    await dialog.getByText(say.counting).waitFor();
    await still("counting");
  });
  await step("the longest answer leaves the buttons where they were", async () => {
    await dialog.getByText(say.count(7), { exact: true }).waitFor();
    await dialog.getByText(say.alone(5), { exact: true }).waitFor();
    await dialog.getByText(say.short, { exact: true }).waitFor();
    await dialog.getByText(say.keeps, { exact: true }).waitFor();
    need((await dialog.getByText(say.mark).count()) === 1, "one row should carry the agenda's mark");
    await still("known");
  });
  await step("its end can be scrolled to", async () => {
    const range = say.range(await lastNight());
    log(`     ${range}`);
    await dialog.getByText(range, { exact: true }).scrollIntoViewIfNeeded();
    await still("scrolled");
  });
  await close();
  await step("a table with no bookings", async () => {
    await forget();
    await open(`Unión ${tag}F`);
    await still("counting");
    await dialog.getByText(say.none).waitFor();
    await still("none");
  });
  await close();
  await step("a read fails", async () => {
    await page.unroute(SEARCH);
    let reads = 0;
    await page.route(SEARCH, (route) => (new URL(route.request().url()).searchParams.get("nightStart") > day(730) && ++reads === 1 ? route.fulfill({ status: 429, json: { code: "rate_limited" } }) : route.continue()));
    await forget();
    await open(`Unión ${tag}A`);
    await dialog.getByText(say.unknown).waitFor();
    await still("unknown");
    need((await dialog.getByText(say.one).count()) === 0, "a number is shown");
  });
  await step("count again", async () => {
    await dialog.getByRole("button", { name: say.again }).tap();
    await dialog.getByText(say.one, { exact: true }).waitFor();
    await still("counted again");
  });
  await close();
  await step("ten openings do not spend the searches of a minute", async () => {
    let reads = 0;
    page.on("request", (r) => { if (r.url().includes("/reservations/search?")) reads++; });
    await forget();
    for (let i = 0; i < 10; i++) {
      await open(`Unión ${tag}${"ABCDE"[i % 5]}`);
      await dialog.getByText(i % 5 === 2 ? say.count(7) : say.one, { exact: true }).waitFor();
      await close();
    }
    log(`     ${reads} searches`);
    need(reads <= 22, `${reads} searches`);
  });
  await step("remove one of two joined tables", async () => {
    await open(`Unión ${tag}B`);
    await dialog.getByText(say.short, { exact: true }).waitFor();
    await reply(dialog.getByRole("button", { name: say.removeTable }));
    await dialog.waitFor({ state: "detached" });
    await page.getByRole("button", { name: say.remove(`Unión ${tag}B`), exact: true }).waitFor({ state: "detached" });
  });
  await step("the other one then says its booking is left without a table", async () => {
    await open(`Unión ${tag}A`);
    await dialog.getByText(say.alone(1), { exact: true }).waitFor();
    need((await dialog.getByText(say.keeps).count()) + (await dialog.getByText(say.short).count()) === 0, "it says the booking keeps a table");
  });
  await step("and it is", async () => {
    await reply(dialog.getByRole("button", { name: say.removeTable }));
    await dialog.waitFor({ state: "detached" });
    const { reservations } = await read(`${V}/reservations/search?dateStart=${day(10)}&dateEnd=${day(11)}`);
    need(reservations.some((r) => r.partySize === 8 && r.time === "16:00" && r.tables.length === 0), "the server still lists a table");
  });
  await step("a service", async () => {
    await open("Todo el día");
    place = "";
    await dialog.getByText(say.service).waitFor();
    await still("service");
  });
  await close(say.keepService);
}, { viewport });
