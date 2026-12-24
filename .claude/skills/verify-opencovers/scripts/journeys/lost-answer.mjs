// New reservation and walk-in on a tablet when the API saves and its answer never arrives. The request reaches the real
// API; only the answer is cut. Every count is read back from the server.
import { run } from "../harness.mjs";

const KINDS = [
  { what: "new reservation", open: "Nueva reserva", send: "Crear reserva", path: "/reservations", unsure: "No sabemos si la reserva se ha guardado" },
  { what: "walk-in", open: "Cliente sin reserva", send: "Sentar cliente", path: "/reservations/walk-in", unsure: "No sabemos si el cliente ha quedado sentado" },
];

await run("lost-answer", async ({ page, step, log }) => {
  const dialog = page.getByRole("dialog");
  const unsure = (kind) => page.locator("[data-sonner-toast]").filter({ hasText: kind.unsure });
  const keys = [];
  page.on("request", (r) => r.method() === "POST" && /\/reservations(\/walk-in)?$/.test(r.url()) && keys.push(r.headers()["idempotency-key"]));

  const loseNext = (kind) =>
    page.route((url) => url.pathname.endsWith(kind.path), async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    }, { times: 1 });

  const saved = (name) =>
    page.evaluate(async (wanted) => {
      const read = async (path) => (await fetch(path)).json();
      const [venue] = (await read("/v1/venues")).venues;
      const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      const { reservations } = await read(`/v1/venues/${venue.id}/reservations/search?nightStart=${day(-2)}&nightEnd=${day(3)}`);
      return reservations.filter((r) => r.guest.name === wanted && r.status !== "cancelled").map((r) => r.id);
    }, name);
  const expectSaved = async (name, count) => {
    const ids = await saved(name);
    log(`     ${name}: ${ids.length} saved, wanted ${count}`);
    if (ids.length !== count) throw new Error(`${name}: ${ids.length} saved, wanted ${count}`);
  };

  // Frees the tables, so that a small restaurant has room for every case and the journey can run again.
  const cancelAll = async (...names) => {
    for (const id of (await Promise.all(names.map(saved))).flat()) {
      await page.evaluate(async (reservation) => {
        const [venue] = (await (await fetch("/v1/venues")).json()).venues;
        await fetch(`/v1/venues/${venue.id}/reservations/${reservation}/cancel`, {
          method: "POST",
          headers: { "Idempotency-Key": crypto.randomUUID() },
        });
      }, id);
    }
  };

  const open = async (kind, name) => {
    await page.getByRole("button", { name: kind.open, exact: true }).tap();
    await dialog.getByLabel("Nombre del cliente").fill(name);
  };
  const send = (kind) => dialog.getByRole("button", { name: kind.send }).tap();
  const closed = () => dialog.waitFor({ state: "detached" });

  page.setDefaultTimeout(8000);

  await step("open the agenda", async () => {
    await page.getByRole("button", { name: "Agenda" }).or(page.getByRole("link", { name: "Agenda" })).first().tap();
    await page.getByRole("button", { name: "Nueva reserva", exact: true }).waitFor();
  });

  for (const kind of KINDS) {
    const guest = (n) => `Prueba ${kind.what} ${n}`;

    await step(`${kind.what}: a lost answer says it is not known`, async () => {
      await open(kind, guest(1));
      await loseNext(kind);
      await send(kind);
      await unsure(kind).waitFor({ timeout: 5000 });
      await expectSaved(guest(1), 1);
    });
    await step(`${kind.what}: the second press leaves one booking`, async () => {
      await send(kind);
      await closed();
      await expectSaved(guest(1), 1);
      if (keys.at(-1) !== keys.at(-2)) throw new Error("the second press sent another key");
      await unsure(kind).waitFor({ state: "detached" });
      await cancelAll(guest(1));
    });

    await step(`${kind.what}: changed details make a new booking`, async () => {
      await open(kind, guest(2));
      await loseNext(kind);
      await send(kind);
      await unsure(kind).first().waitFor();
      await dialog.getByLabel("Nombre del cliente").fill(guest(3));
      await send(kind);
      await closed();
      await expectSaved(guest(2), 1);
      await expectSaved(guest(3), 1);
      await cancelAll(guest(2), guest(3));
    });

    await step(`${kind.what}: two presses before any answer make one booking`, async () => {
      await open(kind, guest(4));
      const before = keys.length;
      const slow = async (route) => {
        const response = await route.fetch();
        await page.waitForTimeout(800);
        await route.fulfill({ response });
      };
      await page.route(`**${kind.path}`, slow);
      // Both in the same task: the button has no time to turn off, as with a double tap on a slow tablet.
      await dialog.locator("form").evaluate((form) => { form.requestSubmit(); form.requestSubmit(); });
      await closed();
      await page.unroute(`**${kind.path}`, slow, { behavior: "wait" });
      const sent = keys.slice(before);
      log(`     ${sent.length} requests, ${new Set(sent).size} key`);
      await expectSaved(guest(4), 1);
      await cancelAll(guest(4));
    });

    await step(`${kind.what}: closed and opened again is another booking`, async () => {
      await open(kind, guest(5));
      await loseNext(kind);
      await send(kind);
      await unsure(kind).first().waitFor();
      await dialog.getByRole("button", { name: "Cancelar" }).tap();
      await closed();
      await unsure(kind).first().waitFor();
      await open(kind, guest(5));
      await send(kind);
      await closed();
      await expectSaved(guest(5), 2);
      await cancelAll(guest(5));
    });

    await step(`${kind.what}: a refusal that arrives gives its reason`, async () => {
      const shown = await unsure(kind).count();
      await open(kind, guest(6));
      await dialog.getByLabel("Tamaño del grupo").fill("400");
      await send(kind);
      await page.getByText(/grupo.*(grande|supera|caben)|No hay (ninguna )?mesa/i).first().waitFor({ timeout: 5000 });
      if ((await unsure(kind).count()) !== shown) throw new Error("a clear refusal was told as unknown");
      await expectSaved(guest(6), 0);
      await dialog.getByRole("button", { name: "Cancelar" }).tap();
      await closed();
    });
  }
});
