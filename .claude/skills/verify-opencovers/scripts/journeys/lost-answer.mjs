// New reservation and walk-in on a tablet when the API saves and its answer never arrives. The request reaches the real
// API; only the answer is cut or held. Every count is read back from the server. `node lost-answer.mjs [tablet|phone]`.
import { clearOfTurn, run, WEB } from "../harness.mjs";

const mode = process.argv[2] ?? "tablet";
const viewport = { tablet: { width: 1180, height: 820 }, phone: { width: 390, height: 844 } }[mode];
if (!viewport) throw new Error(`unknown mode ${mode}`);

const KINDS = [
  { what: "new reservation", open: "Nueva reserva", send: "Crear reserva", path: "/reservations" },
  { what: "walk-in", open: "Cliente sin reserva", send: "Sentar cliente", path: "/reservations/walk-in" },
];

// It looks for what it has just booked in the agenda of tonight.
await clearOfTurn(105);
await run(`lost-answer-${mode}`, async ({ page, step, log }) => {
  const dialog = page.getByRole("dialog");
  // A dialog that closes raises its message again under a new id, and the one it replaces is still fading out.
  const message = (text) => page.locator('[data-sonner-toast]:not([data-removed="true"])').filter({ hasText: text });
  const UNSURE = /no sabemos si se ha guardado/i;
  const unsure = (name) => message(name).filter({ hasText: UNSURE });
  const row = (name) => page.locator("[data-slot=reservation-row]").filter({ hasText: name, hasNotText: "Cancelada" });
  const CLOSED = /pulsa «Enviar otra vez»/;
  const TWIN = /Ya hay otra guardada que puede ser la misma/;
  const sendAgain = () => page.getByRole("button", { name: "Enviar otra vez" }).tap();
  const keys = [];
  page.on("request", (r) => r.method() === "POST" && /\/reservations(\/walk-in)?$/.test(r.url()) && keys.push(r.headers()["idempotency-key"]));

  const loseNext = (kind) =>
    page.route((url) => url.pathname.endsWith(kind.path), async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    }, { times: 1 });

  /** Lets the API save and holds its answer until the returned function is called. */
  const holdNext = async (kind) => {
    let release, fulfilled;
    const until = new Promise((resolve) => (release = resolve));
    const answered = new Promise((resolve) => (fulfilled = resolve));
    const hold = async (route) => {
      const response = await route.fetch();
      await until;
      await route.fulfill({ response });
      fulfilled();
    };
    await page.route(`**${kind.path}`, hold);
    return async () => {
      release();
      await answered;
      await page.unroute(`**${kind.path}`, hold, { behavior: "wait" });
    };
  };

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
  const cancel = () => dialog.getByRole("button", { name: "Cancelar" }).tap();
  const closed = () => dialog.waitFor({ state: "detached" });
  const confirmed = (name) => message(name).filter({ hasText: "Confirmado: se ha guardado." }).waitFor();
  const noButton = async () => {
    await page.waitForTimeout(500);
    if (await page.getByRole("button", { name: "Enviar otra vez" }).count()) throw new Error("it still offers to send it again");
  };
  const takeAway = async (name) => {
    await unsure(name).getByRole("button", { name: "Cerrar" }).tap();
    await nothingInDoubt();
  };
  const nothingInDoubt = () => message(UNSURE).first().waitFor({ state: "detached" });
  /** A long dialog scrolls, and ends above the message on a phone. */
  const expectReachable = async (name) => {
    const button = dialog.getByRole("button", { name });
    await button.scrollIntoViewIfNeeded();
    await expectOnTop(button, name);
  };
  /** What a person can read without doing anything: inside the screen and on top of everything else. */
  const expectOnTop = async (locator, what) => {
    const top = await locator.evaluate((node) => {
      const r = node.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !!at && (node.contains(at) || at.contains(node));
    });
    if (!top) throw new Error(`${what} is covered`);
  };

  page.setDefaultTimeout(8000);

  await step("open the agenda", async () => {
    await page.goto(`${WEB}/?view=agenda`);
    await page.getByRole("button", { name: "Nueva reserva", exact: true }).waitFor();
  });

  for (const kind of KINDS) {
    const guest = (n) => `Prueba ${kind.what} ${n}`;
    // A run that stopped halfway left its bookings.
    await cancelAll(...Array.from({ length: 13 }, (_, i) => guest(i + 1)));

    await step(`${kind.what}: a lost answer says it is not known`, async () => {
      await open(kind, guest(1));
      await loseNext(kind);
      await send(kind);
      await message(guest(1)).filter({ hasText: `Vuelve a pulsar «${kind.send}»` }).waitFor({ timeout: 5000 });
      await page.waitForTimeout(500);
      await expectReachable(kind.send);
      await expectReachable("Cancelar");
      await expectSaved(guest(1), 1);
    });
    await step(`${kind.what}: the second press leaves one booking`, async () => {
      await send(kind);
      await closed();
      await confirmed(guest(1));
      await expectSaved(guest(1), 1);
      if (keys.at(-1) !== keys.at(-2)) throw new Error("the second press sent another key");
      await nothingInDoubt();
      await cancelAll(guest(1));
    });

    await step(`${kind.what}: changed details make a new booking`, async () => {
      await open(kind, guest(2));
      await loseNext(kind);
      await send(kind);
      await unsure(guest(2)).waitFor();
      await dialog.getByLabel("Nombre del cliente").fill(guest(3));
      await send(kind);
      await closed();
      await expectSaved(guest(2), 1);
      await expectSaved(guest(3), 1);
      // Changed in the same window, the second may be the first one corrected, so a person has to look.
      await message(guest(2)).filter({ hasText: TWIN }).waitFor();
      await noButton();
      await takeAway(guest(2));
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

    await step(`${kind.what}: no connection, closed, and sent again from the message`, async () => {
      await open(kind, guest(5));
      await page.context().setOffline(true);
      await send(kind);
      await unsure(guest(5)).waitFor();
      await cancel();
      await closed();
      await message(guest(5)).filter({ hasText: CLOSED }).waitFor();
      await sendAgain();
      await message(guest(5)).filter({ hasText: CLOSED }).waitFor();
      await page.waitForTimeout(500);
    });
    await step(`${kind.what}: with the connection back it is saved once`, async () => {
      await page.context().setOffline(false);
      await sendAgain();
      await confirmed(guest(5));
      await nothingInDoubt();
      await expectSaved(guest(5), 1);
      await cancelAll(guest(5));
    });

    await step(`${kind.what}: saved without an answer, closed, looked up and sent again`, async () => {
      await open(kind, guest(7));
      await loseNext(kind);
      await send(kind);
      await unsure(guest(7)).waitFor();
      await cancel();
      await closed();
      await row(guest(7)).waitFor();
      await sendAgain();
      await confirmed(guest(7));
      await nothingInDoubt();
      await expectSaved(guest(7), 1);
      await cancelAll(guest(7));
    });

    await step(`${kind.what}: typed again, the same details are another booking`, async () => {
      await open(kind, guest(8));
      await send(kind);
      await closed();
      await open(kind, guest(8));
      await send(kind);
      await closed();
      await expectSaved(guest(8), 2);
      await cancelAll(guest(8));
    });

    await step(`${kind.what}: it never arrived, it is typed again, and the old message no longer offers the button`, async () => {
      await open(kind, guest(12));
      await page.context().setOffline(true);
      await send(kind);
      await unsure(guest(12)).waitFor();
      await cancel();
      await closed();
      await message(guest(12)).filter({ hasText: CLOSED }).waitFor();
      await page.context().setOffline(false);
      await open(kind, guest(12));
      await send(kind);
      await closed();
      await message(guest(12)).filter({ hasText: TWIN }).waitFor();
      await noButton();
      await expectSaved(guest(12), 1);
    });
    await step(`${kind.what}: a second party that is really the same can still be made`, async () => {
      await open(kind, guest(12));
      await send(kind);
      await closed();
      await expectSaved(guest(12), 2);
      await takeAway(guest(12));
      await cancelAll(guest(12));
    });

    const answer = await holdNext(kind);
    await step(`${kind.what}: no answer for long says so and keeps waiting`, async () => {
      await open(kind, guest(9));
      const before = keys.length;
      await send(kind);
      await message(guest(9)).filter({ hasText: /Está tardando y todavía no sabemos/ }).waitFor({ timeout: 7000 });
      await page.waitForTimeout(500);
      await expectReachable("Cancelar");
      if (keys.length !== before + 1) throw new Error("it was sent more than once");
    });
    await step(`${kind.what}: its late answer leaves the next guest's dialog alone`, async () => {
      await cancel();
      await closed();
      await message(guest(9)).filter({ hasText: CLOSED }).waitFor();
      await open(kind, guest(10));
      await answer();
      await confirmed(guest(9));
      await nothingInDoubt();
      if ((await dialog.getByLabel("Nombre del cliente").inputValue()) !== guest(10)) throw new Error("the next guest was lost");
      await expectSaved(guest(9), 1);
      await expectSaved(guest(10), 0);
      await send(kind);
      await closed();
      await expectSaved(guest(10), 1);
      await cancelAll(guest(9), guest(10));
    });

    await step(`${kind.what}: a refusal after a lost answer can be read`, async () => {
      await open(kind, guest(11));
      await page.context().setOffline(true);
      await send(kind);
      await unsure(guest(11)).waitFor();
      await page.context().setOffline(false);
      await dialog.getByLabel("Tamaño del grupo").fill("400");
      await send(kind);
      const reason = page.getByText(/grupo.*(grande|supera|caben)|No hay (ninguna )?mesa/i).first();
      await reason.waitFor({ timeout: 5000 });
      await page.waitForTimeout(500);
      await expectOnTop(reason, "the refusal");
      await expectSaved(guest(11), 0);
    });
    await step(`${kind.what}: the one in doubt is still there to send`, async () => {
      await cancel();
      await closed();
      await message(guest(11)).filter({ hasText: CLOSED }).waitFor();
      await sendAgain();
      await confirmed(guest(11));
      await nothingInDoubt();
      await expectSaved(guest(11), 1);
      await cancelAll(guest(11));
    });
  }

  const LEFT = "Al cerrarse la sesión quedó una reserva sin confirmar. Mira la agenda cuando entres.";
  const KIND = KINDS[1];
  /** Everything a person could read from now on, so that a name shown for a moment counts. */
  const watchFor = (name) =>
    page.evaluate((wanted) => {
      window.__shown = [];
      const look = () => document.querySelector("#signin-email") && document.body.innerText.includes(wanted) && window.__shown.push(document.body.innerText);
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    }, name);
  const expectNeverShown = async () => {
    const shown = await page.evaluate(() => window.__shown);
    if (shown.length) throw new Error(`the sign-in screen showed the guest: ${shown[0]}`);
    if ((await page.locator("[data-sonner-toast]").count()) !== 1) throw new Error("the sign-in screen says more than the notice");
  };
  const signInAgain = async () => {
    await page.fill("#signin-email", "demo@opencovers.test");
    await page.fill("#signin-password", "demo-password-123");
    await page.locator("button[type=submit]").tap();
    await page.locator("#signin-email").waitFor({ state: "detached" });
    await page.goto(`${WEB}/?view=agenda`);
    await page.getByRole("button", { name: "Nueva reserva", exact: true }).waitFor();
  };
  const LEAVE = {
    "signing out": async () => {
      await page.locator("header button").last().tap();
      await page.getByRole("menuitem", { name: "Cerrar sesión" }).tap();
    },
    // The session ends by itself, and the app finds out when the tab is looked at again.
    "the session expiring": async () => {
      await page.context().clearCookies();
      await page.waitForTimeout(5500);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    },
  };
  for (const [index, [how, leave]] of Object.entries(LEAVE).entries()) {
    const guest = `Prueba salida ${index + 1}`;
    await step(`${how} with a write in flight names nobody`, async () => {
      await cancelAll(guest);
      const answer = await holdNext(KIND);
      await open(KIND, guest);
      await send(KIND);
      await cancel();
      await closed();
      await message(guest).waitFor();
      await watchFor(guest);
      await leave();
      await page.locator("#signin-email").waitFor();
      await message(LEFT).waitFor();
      await answer();
      await page.waitForTimeout(1500);
      await expectNeverShown();
    });
    await step(`after ${how}, the booking is in the agenda once`, async () => {
      await signInAgain();
      await row(guest).waitFor();
      await expectSaved(guest, 1);
      await cancelAll(guest);
    });
  }
}, { viewport });
