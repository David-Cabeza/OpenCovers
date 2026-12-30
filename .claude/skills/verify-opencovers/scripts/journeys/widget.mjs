// Guest booking on a phone. `node widget.mjs [book|cut]`.
// `book`: the first screen in English, then in Spanish day, time, details, confirmation, then the booking as the staff see it.
// `cut`: the answer to the booking is lost, cut, or replaced by a server in between, before or after the real API
// gets the request. Every count is read back from the server.
import { clearOfTurn, run, seedLog, WEB } from "../harness.mjs";

const key = seedLog().match(/Booking widget: \S+\/w\/(\S+)/)[1];
const guest = `Verify ${Date.now() % 100000}`;
const day = (ahead) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
const mode = process.argv[2] ?? "book";
if (!["book", "cut"].includes(mode)) throw new Error(`unknown mode ${mode}`);

const signInAsStaff = async (page) => {
  await page.goto(WEB);
  await page.fill("#signin-email", "demo@opencovers.test");
  await page.fill("#signin-password", "demo-password-123");
  await page.locator("button[type=submit]").tap();
  // On a phone the sidebar is closed, so wait for the screen itself.
  await page.getByRole("heading", { name: "Servicio" }).waitFor();
};

const booked = async (read, name) => {
  const venues = await read("/v1/venues");
  const venue = (venues.venues ?? venues)[0].id;
  const found = await read(`/v1/venues/${venue}/reservations/search?${new URLSearchParams({ dateStart: day(0), dateEnd: day(90) })}`);
  return found.reservations.filter((r) => r.guest.name === name);
};

async function book({ page, step, read }) {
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
  await step("staff can see the booking", () => signInAsStaff(page));
  await step("the server has the booking", async () => {
    if (!(await booked(read, guest)).length) throw new Error(`search does not return ${guest}`);
  });
}

// The owner's text, and its translations, written here so that the walk does not read what it checks.
const UNSURE = {
  es: "No sabemos si tu reserva se ha guardado. Mira tu correo antes de volver a reservar o llama al restaurante.",
  en: "We do not know whether your booking was saved. Check your email before booking again, or call the restaurant.",
  ca: "No sabem si la teva reserva s'ha desat. Mira el teu correu abans de tornar a reservar o truca al restaurant.",
  fr: "Nous ne savons pas si votre réservation a été enregistrée. Consultez vos e-mails avant de réserver à nouveau ou appelez le restaurant.",
  de: "Wir wissen nicht, ob deine Reservierung gespeichert wurde. Sieh in deine E-Mails, bevor du noch einmal reservierst, oder ruf das Restaurant an.",
  it: "Non sappiamo se la tua prenotazione è stata salvata. Controlla la tua email prima di prenotare di nuovo oppure chiama il ristorante.",
  pt: "Não sabemos se a sua reserva foi guardada. Consulte o seu email antes de voltar a reservar ou ligue para o restaurante.",
};
// For a guest who left only a phone, who gets no email.
const UNSURE_PHONE = {
  es: "No sabemos si tu reserva se ha guardado. Llama al restaurante antes de volver a reservar.",
  en: "We do not know whether your booking was saved. Call the restaurant before booking again.",
  ca: "No sabem si la teva reserva s'ha desat. Truca al restaurant abans de tornar a reservar.",
  fr: "Nous ne savons pas si votre réservation a été enregistrée. Appelez le restaurant avant de réserver à nouveau.",
  de: "Wir wissen nicht, ob deine Reservierung gespeichert wurde. Ruf das Restaurant an, bevor du noch einmal reservierst.",
  it: "Non sappiamo se la tua prenotazione è stata salvata. Chiama il ristorante prima di prenotare di nuovo.",
  pt: "Não sabemos se a sua reserva foi guardada. Ligue para o restaurante antes de voltar a reservar.",
};

async function cut({ page, step, read, log, answer }) {
  const posts = [];
  const isCreate = (url) => url.pathname.startsWith("/v1/public/") && url.pathname.endsWith("/reservations");
  page.on("request", (r) => r.method() === "POST" && isCreate(new URL(r.url())) && posts.push(r.headers()["idempotency-key"]));
  const guestName = (what) => `Corte ${what} ${Date.now() % 100000}`;

  /** The next create reaches the API, and the browser gets `how` instead of its answer. */
  const loseNext = (how) =>
    page.route(isCreate, async (route) => {
      const response = await route.fetch();
      if (response.status() !== 200) throw new Error(`the API answered ${response.status()}`);
      if (how === "lost") return route.abort("connectionreset");
      await route.fulfill({ status: 200, contentType: "application/json", body: (await response.text()).slice(0, 40) });
    }, { times: 1 });

  const alert = page.getByRole("alert");
  // The submit button is the only one of the last step whose type is submit, in every language.
  const send = () => page.locator("form button[type=submit]").tap();
  const notice = async (text) => {
    await alert.filter({ hasText: text }).waitFor({ timeout: 30_000 });
    const said = await alert.textContent();
    if (said !== text) throw new Error(`the notice reads: ${said}`);
    const box = await alert.boundingBox();
    const height = page.viewportSize().height;
    log(`     notice at ${Math.round(box.y)}-${Math.round(box.y + box.height)} of a screen ${height} high`);
    if (box.y < 0 || box.y + box.height > height) throw new Error("the notice is outside the screen");
  };
  const confirmed = () => page.locator("input[readonly]").waitFor({ timeout: 30_000 });

  const phoneNumber = () => `+34 6${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  const fillDetails = async (locale, name, contact = `${name.replaceAll(" ", ".").toLowerCase()}@example.com`) => {
    await page.goto(`${WEB}/w/${key}?lang=${locale}`);
    await page.locator("input[type=radio][name$='-time']").first().check({ force: true });
    await page.locator("form button[type=submit]").tap();
    // The summary has its edit buttons, then back and continue.
    await page.locator("ul li").first().waitFor();
    await page.locator("main button").last().tap();
    await page.locator("input[autocomplete=name]").fill(name);
    await page.locator("input[autocomplete=email]").fill(contact);
  };

  const guests = [];
  await signInAsStaff(page);

  for (const [locale, text] of Object.entries(UNSURE)) {
    const name = guestName(locale);
    guests.push(name);
    await step(`${locale}: the answer is lost and the notice shows`, async () => {
      await fillDetails(locale, name);
      await loseNext("lost");
      await send();
      await notice(text);
    });
  }

  for (const [locale, text] of Object.entries(UNSURE_PHONE)) {
    const name = guestName(`tel ${locale}`);
    guests.push(name);
    await step(`${locale}: a guest with only a phone is asked to call`, async () => {
      await fillDetails(locale, name, phoneNumber());
      await loseNext("lost");
      await send();
      await notice(text);
    });
  }

  for (const status of [403, 404, 408, 502, 504, 520, 524]) {
    for (const when of ["before", "after"]) {
      const name = guestName(`${status} ${when}`);
      guests.push(name);
      await step(`${status} ${when} the API gets it, twice, and the third press books once`, async () => {
        const phone = when === "before";
        await fillDetails("es", name, phone ? phoneNumber() : undefined);
        const sent = posts.length;
        await page.route(isCreate, async (route) => {
          if (when === "after") await route.fetch();
          await route.fulfill({ status, contentType: "text/html", body: "<html>Sorry</html>" });
        }, { times: 2 });
        for (let press = 1; press <= 2; press += 1) {
          const answered = page.waitForResponse((r) => r.request().method() === "POST" && isCreate(new URL(r.url())));
          await send();
          await answered;
          await notice((phone ? UNSURE_PHONE : UNSURE).es);
        }
        await send();
        await confirmed();
        const keys = new Set(posts.slice(sent));
        if (keys.size !== 1) throw new Error(`${keys.size} keys over three presses`);
      });
    }
  }

  const again = guestName("otra");
  guests.push(again);
  await step("pressing again sends the same key and confirms", async () => {
    await fillDetails("es", again);
    const before = posts.length;
    await loseNext("lost");
    await send();
    await notice(UNSURE.es);
    await send();
    await confirmed();
    const [first, second] = posts.slice(before);
    answer("Idempotency-Key of the two presses", `${first}\n${second}`);
    if (!first || first !== second) throw new Error("the second press changed the key");
  });

  const halved = guestName("cuerpo");
  guests.push(halved);
  await step("the answer is cut halfway and the notice shows", async () => {
    await fillDetails("es", halved);
    await loseNext("cut");
    await send();
    await notice(UNSURE.es);
  });
  await step("a screen reader is given the notice as an alert", async () => {
    answer("accessibility tree of the alert", await alert.ariaSnapshot());
  });

  await step("pressing again after a cut answer confirms", async () => {
    await send();
    await confirmed();
  });

  const offline = guestName("sinred");
  await step("with no network before the press, the usual notice", async () => {
    await fillDetails("es", offline);
    await page.context().setOffline(true);
    await send();
    await notice("No hemos podido conectar. Comprueba la conexión e inténtalo otra vez.");
  });
  await step("with the network back, the same press books", async () => {
    await page.context().setOffline(false);
    await send();
    await confirmed();
  });
  guests.push(offline);

  await step("the server has one booking for each guest", async () => {
    await page.goto(WEB);
    await page.getByRole("heading", { name: "Servicio" }).waitFor();
    const counts = [];
    for (const name of guests) counts.push([name, (await booked(async (route) => (await page.request.get(`${WEB}${route}`)).json(), name)).length]);
    answer("bookings for each guest", counts.map(([name, n]) => `${name}: ${n}`).join("\n"));
    const wrong = counts.filter(([, n]) => n !== 1);
    if (wrong.length) throw new Error(`not one booking each: ${JSON.stringify(wrong)}`);
  });
}

// It books the first time offered, which stops being offered when its quarter of an hour comes.
await clearOfTurn(10, { every: 15 });
await run(`widget-${mode}`, mode === "book" ? book : cut, { viewport: { width: 390, height: 844 }, signIn: false });
