// Two browsers of one venue: what one does shows on the agenda, the Service screen and the floor plan of the other in a
// few seconds, nothing is read again while nothing happens, and nobody loses what they were doing.
import { clearOfTurn, launch, run, WEB } from "../harness.mjs";

const WITHIN_MS = 8_000;
// A name of this run: a cancelled booking of the last one is still in the agenda.
const RUN = Date.now().toString(36).slice(-4);
const GUESTS = ["directo", "vuelta", "mientras", "caducado", "plano"].map((name) => `Prueba ${name} ${RUN}`);

await run("live-agenda", async ({ page, step, log, center }) => {
  // The other tablet, in a browser of its own.
  const browser = await launch();
  try {
    const other = await (await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true, locale: "es-ES" })).newPage();

    const reads = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      const name = path.match(/\/(events|agenda|floor)$/)?.[1];
      if (name) reads.push({ name, at: Date.now() });
    });
    const since = (at, name) => reads.filter((r) => r.at >= at && r.name === name).length;

    const api = (path, body) =>
      other.evaluate(async ([path, body]) => {
        const [venue] = (await (await fetch("/v1/venues")).json()).venues;
        const res = await fetch(`/v1/venues/${venue.id}${path}`, body && {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
      }, [path, body]);
    /** The live bookings whose guest's name starts like this. */
    const saved = async (start) => {
      const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      const { reservations } = (await api(`/reservations/search?nightStart=${day(-2)}&nightEnd=${day(5)}`)).body;
      return reservations.filter((r) => r.guest.name?.startsWith(start) && r.status !== "cancelled");
    };
    // Those of a run that stopped halfway too, or its tables would be taken.
    const cancelAll = async () => {
      for (const r of await saved("Prueba ")) await api(`/reservations/${r.id}/cancel`, {});
    };
    page.setDefaultTimeout(WITHIN_MS);
    other.setDefaultTimeout(WITHIN_MS);
    const go = (on, view, day) => on.goto(`${WEB}/?view=${view}${day ? `&date=${day}` : ""}`);
    // Three days ahead, inside the opening hours, so the journey runs at any hour.
    const ahead = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

    /** Books from the other tablet, by its screen. */
    const book = async (name) => {
      await other.getByRole("button", { name: "Nueva reserva", exact: true }).tap();
      const dialog = other.getByRole("dialog");
      await dialog.getByLabel("Nombre del cliente").fill(name);
      await dialog.getByRole("button", { name: "Crear reserva" }).tap();
      await dialog.waitFor({ state: "detached" }).catch(async () => {
        throw new Error(`the other tablet could not book: ${(await dialog.innerText()).replace(/\n+/g, " | ")}`);
      });
      return Date.now();
    };
    const seenAfter = async (locator, at, what) => {
      await locator.first().waitFor({ timeout: WITHIN_MS });
      log(`     ${what}: ${((Date.now() - at) / 1000).toFixed(1)} s after it was saved`);
    };
    const visibility = (state) =>
      page.evaluate((value) => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
        document.dispatchEvent(new Event("visibilitychange"));
      }, state);

    await step("the other tablet signs in", async () => {
      await other.goto(WEB);
      await other.fill("#signin-email", "demo@opencovers.test");
      await other.fill("#signin-password", "demo-password-123");
      await other.locator("button[type=submit]").tap();
      await other.locator("#signin-email").waitFor({ state: "detached" });
      await cancelAll();
      await go(other, "agenda", ahead);
      await other.locator("[data-slot=reservation-row]").first().waitFor();
    });

    await step("nothing is read again while nothing happens", async () => {
      await go(page, "agenda", ahead);
      await page.locator("[data-slot=reservation-row]").first().waitFor();
      // Settled, and well inside the 30 seconds of the timer.
      await page.waitForTimeout(3_000);
      const from = Date.now();
      await page.waitForTimeout(20_000);
      log(`     in 20 s: ${since(from, "events")} events, ${since(from, "agenda")} agenda, ${since(from, "floor")} floor`);
      if (since(from, "agenda") + since(from, "floor") !== 0) throw new Error("the screens were read with nothing new");
      if (since(from, "events") < 3) throw new Error("the feed is not being asked");
    });

    await step("a booking of the other tablet is in the agenda", async () => {
      const at = await book(GUESTS[0]);
      await seenAfter(page.getByText(GUESTS[0]), at, "agenda");
    });

    await step("a hidden tab asks nothing and catches up when it is back", async () => {
      await visibility("hidden");
      await page.waitForTimeout(500);
      const from = Date.now();
      await book(GUESTS[1]);
      await page.waitForTimeout(12_000);
      const asked = reads.filter((r) => r.at >= from).length;
      if (asked !== 0) throw new Error(`${asked} reads while hidden`);
      const back = Date.now();
      await visibility("visible");
      await page.getByText(GUESTS[1]).first().waitFor({ timeout: 3_000 });
      log(`     0 reads in 12 s hidden, up to date ${Date.now() - back} ms after coming back`);
    });

    await step("a half-written reservation stays as it is", async () => {
      await page.getByRole("button", { name: "Nueva reserva", exact: true }).tap();
      const name = page.getByRole("dialog").getByLabel("Nombre del cliente");
      await name.fill("A medio escr");
      const at = await book(GUESTS[2]);
      await page.locator("[data-slot=reservation-row]").filter({ hasText: GUESTS[2] }).waitFor({ state: "attached", timeout: WITHIN_MS });
      log(`     behind the dialog: ${((Date.now() - at) / 1000).toFixed(1)} s`);
      if ((await name.inputValue()) !== "A medio escr") throw new Error("the name was lost");
      if (!(await name.evaluate((el) => el === document.activeElement))) throw new Error("the focus was lost");
    });

    await step("an expired cursor reads the screens once and starts over", async () => {
      await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).tap();
      const asked = [];
      await page.route((url) => url.pathname.endsWith("/events"), async (route) => {
        const expired = asked.length === 0;
        asked.push(new URL(route.request().url()).searchParams.get("cursor"));
        if (expired) await route.fulfill({ status: 400, json: { code: "expired_cursor", message: "expired_cursor", retryable: false } });
        else await route.continue();
      });
      const from = Date.now();
      await book(GUESTS[3]);
      await page.getByText(GUESTS[3]).first().waitFor({ timeout: WITHIN_MS });
      // The feed starts over at the pace of the timer.
      while (asked.length < 2 && Date.now() - from < 40_000) await page.waitForTimeout(500);
      if (asked[0] === null || asked[1] !== null) throw new Error(`cursors asked: ${asked}`);
      await page.unroute((url) => url.pathname.endsWith("/events")).catch(() => {});
      log(`     refused with a cursor, then asked without one ${((Date.now() - from) / 1000).toFixed(0)} s later`);
    });

    await step("a booking of the other tablet takes its table on the floor plan", async () => {
      await go(page, "floor", ahead);
      await page.locator("[data-object^='table:']").first().waitFor();
      const [{ time }] = await saved(GUESTS[0]);
      await page.getByLabel("Hora", { exact: true }).fill(time);
      await page.waitForTimeout(1_500);
      const at = await book(GUESTS[4]);
      await seenAfter(page.getByLabel(GUESTS[4]), at, "floor plan");
    });

    // It holds a booking of tonight in the air for eight seconds.
    await clearOfTurn(25);
    await step("a booking moved elsewhere during a drag is not moved back, and moves on a second try", async () => {
      await go(page, "service");
      const list = page.getByRole("region", { name: "Reservas de esta noche" });
      await list.getByRole("button", { name: "Todas", exact: true }).tap();
      const id = await list.locator("li[data-drag-reservation]").first().getAttribute("data-drag-reservation");
      const row = list.locator(`li[data-drag-reservation="${id}"]`);
      await row.scrollIntoViewIfNeeded();
      await page.waitForTimeout(1_500);
      const booking = (await api(`/reservations/${id}`)).body;
      const minutes = (r) => Date.parse(`${r.date}T${r.time}Z`) / 60_000;
      // Free now is not free at its time: those of a booking within four hours of it are left out too.
      const near = (await api(`/agenda?night=${booking.serviceDate}`)).body.reservations
        .filter((r) => ["booked", "seated"].includes(r.status) && Math.abs(minutes(r) - minutes(booking)) < 240)
        .flatMap((r) => r.tables);
      const free = (await api("/floor")).body.tables.filter((t) => !t.occupied && t.seats >= booking.partySize && !near.includes(t.id));
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [p] : [] });
      const pick = async () => {
        const from = await center(row);
        await touch("touchStart", from);
        await page.waitForTimeout(500);
        return from;
      };
      const drop = async (from, table) => {
        const to = await center(page.locator(`[data-object="table:${table.id}"]`));
        for (let i = 1; i <= 8; i++) await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 });
        await touch("touchEnd");
      };
      const says = page.locator("[data-sonner-toast]");
      const at = async () => (await api(`/reservations/${id}`)).body.tables.join();
      // The row counts the minutes its guest is late as of when it was last drawn, and lifting it draws it again. So it is
      // drawn now, with no minute about to turn before it is lifted.
      await page.waitForFunction(() => new Date().getSeconds() < 55);
      for (const filter of ["Por llegar", "Todas"]) await list.getByRole("button", { name: filter, exact: true }).tap();
      const before = await row.innerText();
      const from = await pick();
      // The other tablet moves it to another table with the booking in the air.
      let elsewhere;
      for (const table of free) {
        const res = await api(`/reservations/${booking.id}/modify`, { tables: [table.id], version: booking.version });
        if (res.status === 200) { elsewhere = table; break; }
      }
      if (!elsewhere) throw new Error("the other tablet found no table");
      const started = Date.now();
      await page.waitForTimeout(8_000);
      if (since(started, "agenda") !== 0) throw new Error("the list was read again under the finger");
      if ((await row.innerText()) !== before) throw new Error("the row changed under the finger");
      const wanted = free.find((t) => t.id !== elsewhere.id);
      await drop(from, wanted);
      await says.filter({ hasText: "ha cambiado" }).waitFor();
      if ((await at()) !== elsewhere.id) throw new Error(`it is at ${await at()}, the other tablet put it at ${elsewhere.id}`);
      await row.filter({ hasText: elsewhere.name }).waitFor();
      // With the change on screen, the same drag works.
      await drop(await pick(), wanted);
      await says.filter({ hasText: `pasa a ${wanted.name}` }).waitFor();
      if ((await at()) !== wanted.id) throw new Error(`it is at ${await at()}, not at ${wanted.id}`);
      log(`     refused after ${elsewhere.name}, and then moved to ${wanted.name}`);
    });

    await cancelAll();
  } finally {
    await browser.close();
  }
});
