// Settings on a tablet, for a new restaurant. `node venue-settings.mjs [general|online]`: the General section (rules,
// guest data, booking policy) or the Online one (public profile, booking page, logo, guest email). Each change,
// and each refusal, is read back from the server, or from the page that a guest or a search engine opens.
import path from "node:path";
import { ROOT, run, WEB } from "../harness.mjs";
import { need, ownVenue, RUN, show } from "../own-venue.mjs";

const pass = process.argv[2] ?? "general";
const LOGO = path.join(ROOT, "apps/api/src/demo/template-logo.png");
const PRIVACY = "https://example.com/privacidad";

await run(`venue-settings-${pass}`, async ({ page, step, read, answer, twice, center, reply }) => {
  page.setDefaultTimeout(15_000);
  const dialog = page.getByRole("dialog");
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  const toast = (text) => page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
  let V;
  let admin;
  const config = () => read(`${V}/config`);
  const online = () => read(`${V}/online-booking`);
  const isOn = async (id) => (await page.locator(id).getAttribute("aria-checked")) === "true";
  /** Presses a save button and waits until the server took it. */
  const save = async (name) => {
    const answered = page.waitForResponse((r) => r.request().method() === "PUT");
    await button(name).tap();
    need((await answered).ok(), `${name}: the server refused it`);
  };
  /** Gives what a public address answers to someone with no session. */
  const visit = async (url) => {
    const res = await fetch(url);
    const text = await res.text();
    answer(`${url}, with no session -> ${res.status} ${res.headers.get("content-type")}`, res.headers.get("content-type")?.startsWith("image/") ? "(an image)" : text);
    return { status: res.status, type: res.headers.get("content-type"), text };
  };

  const general = async () => {
    await step("open the settings of a new restaurant", async () => {
      ({ V, userId: admin } = await ownVenue(page, "general", { services: [{ name: "cena", openStart: "19:00", openEnd: "02:00" }] }));
      await page.goto(`${WEB}/?view=setup`);
      await heading("Ajustes").waitFor();
      need((await page.getByRole("tab").allInnerTexts()).join() === "General,En línea,Sala,Desarrolladores", "not those four sections");
      await page.getByLabel("Dirección de avisos").waitFor();
    });
    await step("it does not take bookings without a notice address", async () => {
      await page.locator("#enabled").tap();
      const answered = page.waitForResponse((r) => r.request().method() === "PUT");
      await button("Guardar ajustes").tap();
      need((await answered).status() >= 400, "the server took it");
      await page.locator("[data-sonner-toast][data-type=error]").first().waitFor();
    });
    await step("the server still takes none", async () => {
      need((await config()).enabled === false, "it takes bookings");
    });
    await step("take bookings, with rules of its own", async () => {
      await page.getByLabel("Dirección de avisos").fill("avisos@example.com");
      await page.getByLabel("Intervalo entre franjas").fill("30");
      await page.getByLabel("Antelación mínima").fill("45");
      await page.getByLabel("Margen de última entrada").fill("20");
      await page.getByLabel("Límite de sobreventa").fill("4");
      await save("Guardar ajustes");
      await toast("Ajustes guardados").waitFor();
      await page.reload();
      await page.getByLabel("Dirección de avisos").waitFor();
      need((await page.locator("#enabled").getAttribute("aria-checked")) === "true", "the switch is off after a reload");
      await show(page.getByLabel("Límite de sobreventa"));
    });
    await step("the server has the rules", async () => {
      const c = await config();
      need(c.enabled && c.noticeAddress === "avisos@example.com", "it takes no bookings");
      need(c.slotIntervalMinutes === 30 && c.leadTimeMinutes === 45 && c.lastSeatingOffsetMinutes === 20 && c.overbookingCeiling === 4, "other rules");
    });
    await step("an interval of 3 minutes is refused", async () => {
      await page.getByLabel("Intervalo entre franjas").fill("3");
      await button("Guardar ajustes").tap();
      await toast("de 5 a 240").waitFor();
    });
    await step("the server keeps 30 minutes", async () => {
      need((await config()).slotIntervalMinutes === 30, "the interval changed");
    });

    await step("a day that changes during dinner is saved with a warning", async () => {
      await page.getByLabel("Intervalo entre franjas").fill("30");
      await page.getByLabel("El día cambia a las").fill("01:00");
      await save("Guardar ajustes");
      const warning = page.getByText("cena está abierto a la hora en que cambia el día (01:00)");
      await show(warning);
    });
    await step("the server has the new hour", async () => {
      need((await config()).dayChangeTime === "01:00", "another hour");
    });

    let kept;
    const days = page.getByLabel("Días que se conservan los datos de clientes");
    await step("shortening how long guest data is kept asks first", async () => {
      kept = Number(await days.inputValue());
      await days.fill("60");
      await button("Guardar ajustes").tap();
      await dialog.getByText("¿Conservar los datos de clientes solo 60 días?").waitFor();
      await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    });
    await step("and can be left as it was", async () => {
      await reply(dialog.getByRole("button", { name: `Seguir con ${kept} días` }));
      await dialog.waitFor({ state: "detached" });
      need(Number(await days.inputValue()) === kept, "the field keeps 60");
    });
    await step("the server keeps the old period", async () => {
      need((await config()).retentionDays === kept, "it was shortened");
    });
    await step("shorten it", async () => {
      await days.fill("60");
      await button("Guardar ajustes").tap();
      await reply(dialog.getByRole("button", { name: "Acortar a 60 días" }));
      await dialog.waitFor({ state: "detached" });
      await toast("Ajustes guardados").waitFor();
    });
    await step("the server has 60 days, and the log who changed it", async () => {
      need((await config()).retentionDays === 60, "another period");
      const [last] = (await read(`${V}/audit`)).entries;
      need(last.action === "retention_changed" && last.retentionDaysFrom === kept && last.retentionDaysTo === 60, "the log does not say it");
      need(last.actorUserId === admin, `the log says it was ${last.actorUserId}`);
    });
    const years = page.getByLabel("Años que se conservan bloqueados los datos borrados");
    let blocked;
    await step("nine years of blocked data are refused", async () => {
      blocked = Number(await years.inputValue());
      await years.fill("9");
      await button("Guardar ajustes").tap();
      await page.getByText("Escribe un número entero de 1 a 6.").waitFor();
      await show(years);
    });
    await step("the server keeps the old years", async () => {
      need((await config()).blockingYears === blocked, "another period");
    });
    await step("keep them blocked for two", async () => {
      await years.fill("2");
      await save("Guardar ajustes");
      await page.reload();
      await show(years);
      need((await years.inputValue()) === "2", "the field lost it");
    });
    await step("the server has two years", async () => {
      need((await config()).blockingYears === 2, "another period");
    });

    await step("a booking policy with a wrong date is refused", async () => {
      await page.getByLabel("Días de antelación").fill("60");
      await page.getByLabel("Reservas por cliente y día").fill("2");
      await page.getByLabel("Fechas bloqueadas").fill("2027-02-30");
      await button("Guardar política de reservas").tap();
      await page.getByText("no es una fecha válida").waitFor();
    });
    await step("the server has no booking policy yet", async () => {
      const c = await config();
      need(c.maxAdvanceDays !== 60 && c.maxActivePerGuestPerDay !== 2 && c.blockedDates.length === 0, "it saved a part");
    });
    await step("save a day and a range as closed", async () => {
      await page.getByLabel("Fechas bloqueadas").fill("2027-12-31..2028-01-02\n2027-12-25");
      await save("Guardar política de reservas");
      await toast("Política de reservas guardada").waitFor();
      await page.reload();
      await show(page.getByLabel("Fechas bloqueadas"));
      const lines = await page.getByLabel("Fechas bloqueadas").inputValue();
      need(lines === "2027-12-25\n2027-12-31..2028-01-02", `the field says ${lines}`);
    });
    await step("the server has the policy", async () => {
      const c = await config();
      need(c.maxAdvanceDays === 60 && c.maxActivePerGuestPerDay === 2, "other limits");
      need(JSON.stringify(c.blockedDates).includes("2027-12-25") && JSON.stringify(c.blockedDates).includes("2028-01-02"), "other dates");
    });
  };

  const onlineSection = async () => {
    let venue;
    await step("open the online section of a new restaurant", async () => {
      venue = await ownVenue(page, "linea", {
        services: [{ name: "comida", openStart: "13:00", openEnd: "16:00" }, { name: "cena", openStart: "20:00", openEnd: "23:30" }],
        tables: [
          { id: "1", name: "Mesa 1", seats: 4, zone: "Sala", shape: "square", x: 48, y: 48 },
          { id: "2", name: "Terraza 1", seats: 4, zone: "Terraza", shape: "round", x: 240, y: 48 },
        ],
      });
      V = venue.V;
      await page.goto(`${WEB}/?section=online`);
      await heading("Perfil público").waitFor();
      await heading("Reserva en línea").waitFor();
    });

    let profileUrl;
    await step("the public profile is not published without an address", async () => {
      await page.locator("#pp-enabled").tap();
      await button("Guardar perfil público").tap();
      await page.getByText("Falta: la calle, la ciudad o localidad, el país.").waitFor();
      profileUrl = await page.getByLabel("Dirección pública del JSON-LD").inputValue();
    });
    await step("nobody can read it", async () => {
      need((await visit(profileUrl)).status === 404, "it is published");
    });
    await step("publish it", async () => {
      await page.getByLabel("Calle").fill("Calle de Prueba 1");
      await page.getByLabel("Ciudad o localidad").fill("Madrid");
      await page.getByLabel("País").fill("ES");
      await page.getByLabel("Teléfono").fill("+34 910 000 000");
      await page.getByLabel("Cocina").fill("Española");
      await page.getByLabel("Rango de precios").selectOption("$$");
      await save("Guardar perfil público");
      await page.getByText("Publicado", { exact: true }).waitFor();
    });
    await step("a search engine reads it", async () => {
      const { status, text } = await visit(profileUrl);
      const data = JSON.parse(text);
      need(status === 200 && data.name === venue.name && data.telephone === "+34 910 000 000" && data.servesCuisine === "Española" && data.priceRange === "$$", "not what was typed");
      const { streetAddress, addressLocality, addressCountry } = data.address;
      need(streetAddress === "Calle de Prueba 1" && addressLocality === "Madrid" && addressCountry === "ES", `it is in ${streetAddress}, ${addressLocality}, ${addressCountry}`);
    });

    await step("the booking page asks for a privacy notice, and for a restaurant that takes bookings", async () => {
      await page.locator("#ob-enabled").tap();
      await page.getByText("Para activar la reserva en línea, añade la dirección de tu aviso de privacidad.").waitFor();
      await page.getByText("No basta con activar la reserva en línea").waitFor();
      await show(page.locator("#ob-enabled"));
    });
    await step("the server has it off", async () => {
      need((await online()).enabled === false, "it is on");
    });
    await step("follow its button to take bookings, and lose nothing typed", async () => {
      await page.getByLabel("Dirección del aviso de privacidad").fill(PRIVACY);
      await button("Ir a «Aceptar reservas»").tap();
      await page.getByLabel("Dirección de avisos").fill("avisos@example.com");
      await page.locator("#enabled").tap();
      await save("Guardar ajustes");
      await tab("En línea").tap();
      need((await page.getByLabel("Dirección del aviso de privacidad").inputValue()) === PRIVACY, "the address typed is lost");
      await show(page.getByLabel("Dirección del aviso de privacidad"));
    });
    await step("turn it on, with its limits, zones and look", async () => {
      await page.getByLabel("Grupo más grande").fill("6");
      await page.getByLabel("Antelación mínima (minutos)").fill("90");
      await page.getByLabel("Horizonte de reserva (días)").fill("30");
      for (const zone of ["Sala", "Terraza"]) await page.locator("label").filter({ hasText: zone }).filter({ has: page.locator("input[type=checkbox]") }).tap();
      await page.locator("#ob-service-names").tap();
      await page.getByLabel("Nombre del responsable").fill("Prueba, S. L.");
      await page.getByLabel("Contacto para el cliente").fill("datos@example.com");
      await page.getByLabel("Webs que pueden incrustar la página").fill("https://example.com");
      await page.getByLabel("Botones", { exact: true }).fill("#7a1f3d");
      await page.getByLabel("Radio de esquinas (px)").fill("16");
      await page.getByLabel("Tipografía", { exact: true }).selectOption({ label: "Serif" });
      await page.locator("#ob-dark-palette").tap();
      await page.getByRole("img", { name: "Vista previa de la página de reservas en modo oscuro" }).waitFor();
      await save("Guardar reserva en línea");
      await page.getByText("Activa", { exact: true }).waitFor();
    });
    let key;
    await step("the server has all of it", async () => {
      const o = await online();
      key = o.bookingKey;
      need(o.enabled && key, "it is off");
      need((await config()).enabled, "the restaurant takes no bookings");
      need(o.maxPartySize === 6 && o.leadTimeMinutes === 90 && o.maxAdvanceDays === 30, "other limits");
      need(o.publicZones.join() === "Sala,Terraza" && o.showServiceNames, "other zones");
      need(o.privacyNoticeUrl === PRIVACY && o.controllerName === "Prueba, S. L." && o.controllerContact === "datos@example.com", "another privacy notice");
      need(o.allowedOrigins.join() === "https://example.com", "other sites");
      need(o.theme.colors.primary === "#7a1f3d" && o.theme.radius === 16 && o.theme.font === "serif" && o.theme.darkColors, "another look");
    });
    await step("the code to embed it has its address", async () => {
      const code = page.getByLabel("Código para incrustar con altura automática (recomendado)");
      await show(code);
      const script = await code.inputValue();
      need(script.includes(`src="${WEB}/w/embed.js"`) && script.includes(`data-key="${key}"`), `the script is ${script}`);
      need((await page.getByLabel("Código para incrustar con altura fija").inputValue()).includes(`src="${WEB}/w/${key}`), "the frame has another address");
    });
    await step("the guest sees the colour of the restaurant", async () => {
      await page.goto(`${WEB}/w/${key}`);
      const next = page.getByRole("button", { name: "Continuar" });
      await next.waitFor();
      const colour = await next.evaluate((el) => getComputedStyle(el).backgroundColor);
      need(colour === "rgb(122, 31, 61)", `the button is ${colour}`);
    });

    await step("a text that is hard to read is saved with a warning", async () => {
      await page.goto(`${WEB}/?section=online`);
      await page.getByLabel("Texto", { exact: true }).fill("#bbbbbb");
      await save("Guardar reserva en línea");
      const warning = page.getByText("Guardado, pero el color del texto tiene un contraste");
      await show(warning);
    });
    await step("the server has that text colour", async () => {
      const { colors } = (await online()).theme;
      need(colors.text === "#bbbbbb" && colors.primary === "#7a1f3d", `text ${colors.text}, buttons ${colors.primary}`);
    });
    await step("go back to the look of the start", async () => {
      await button("Restablecer el aspecto por defecto").tap();
      await save("Guardar reserva en línea");
      need((await page.getByLabel("Texto", { exact: true }).inputValue()) === "#1c1b19", "another colour");
    });
    await step("the server has no look of its own left", async () => {
      const { theme } = await online();
      need(Object.keys(theme).length === 0, `it keeps ${JSON.stringify(theme)}`);
    });

    const file = page.getByTestId("logo-file");
    await step("a logo that is not an image it takes is refused", async () => {
      await file.setInputFiles({ name: "logo.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") });
      const problem = page.locator("#ob-logo-upload-error");
      await show(problem);
    });
    await step("the server has no logo", async () => {
      need((await online()).logo === null, "it took it");
    });
    await step("upload a logo", async () => {
      await file.setInputFiles(LOGO);
      await page.getByText("Logotipo subido.").waitFor();
      const shown = page.getByRole("img", { name: "El logotipo subido del local" });
      await shown.waitFor();
      await page.waitForFunction((img) => img.complete && img.naturalWidth === 256, await shown.elementHandle());
    });
    let logo;
    await step("anyone can load it", async () => {
      logo = (await online()).logo;
      need(logo.width === 256 && logo.height === 256, "another size");
      const { status, type } = await visit(logo.url);
      need(status === 200 && type === "image/png", "it does not load");
    });
    await step("take the logo off, after being asked", async () => {
      await button("Quitar logotipo").tap();
      await reply(dialog.getByRole("button", { name: "Quitar logotipo" }));
      await dialog.waitFor({ state: "detached" });
      await page.getByText("No hay logotipo subido").waitFor();
    });
    await step("nobody can load it any more", async () => {
      need((await online()).logo === null, "the server keeps it");
      need((await visit(logo.url)).status === 404, "it still loads");
    });

    await step("a mail account of its own says that it sends nothing until the sender is confirmed", async () => {
      await tab("General").tap();
      await page.getByLabel("Dirección de envío").fill("reservas@example.com");
      await page.getByLabel("Clave de API de Resend").fill(`re_prueba_${RUN}`);
      await save("Guardar ajustes");
      await page.getByText("No se envía ningún email: el envío está desactivado.").waitFor();
      await page.getByText("No se está enviando email a los clientes.").waitFor();
    });
    await step("confirm the sender, and guest email is on", async () => {
      await button("Confirmar remitente e identidad").tap();
      await page.getByText("Se está enviando email a los clientes.").waitFor();
      await page.getByText("El email de este local sale desde su propia cuenta de Resend").waitFor();
    });
    await step("the server has it confirmed, and its answer does not have the mail key", async () => {
      const c = await config();
      need(c.notificationsEnabled && c.emailDefault.confirmedAt && c.mailSender === "venue", "it is not confirmed");
      need(!JSON.stringify(c).includes(`re_prueba_${RUN}`), "the answer has the key");
    });
    await step("with email on, open the waitlist to guests", async () => {
      await tab("En línea").tap();
      await page.locator("#ob-waitlist").tap();
      await save("Guardar reserva en línea");
      await page.reload();
      await page.locator("#ob-waitlist[aria-checked=true]").waitFor();
      await show(page.locator("#ob-waitlist"));
    });
    await step("the server has the waitlist open", async () => {
      need((await online()).waitlistEnabled, "it is closed");
    });
    await step("turn guest email off and take the mail key away", async () => {
      await tab("General").tap();
      await page.getByLabel("Desactivado", { exact: true }).check();
      await save("Guardar ajustes");
      await page.getByText("No se está enviando email a los clientes.").waitFor();
      await button("Quitar la clave guardada").tap();
      await reply(dialog.getByRole("button", { name: "Quitar clave" }));
      await dialog.waitFor({ state: "detached" });
      await button("Quitar la clave guardada").waitFor({ state: "detached" });
    });
    await step("the server has guest email off, and no mail key", async () => {
      const c = await config();
      need(c.notificationsEnabled === false && c.resendConfigured === false, "it still can send");
    });

    await step("change the key of the booking page, after being asked", async () => {
      await tab("En línea").tap();
      await button("Cambiar clave").scrollIntoViewIfNeeded();
      await twice(await center(button("Cambiar clave")), 150);
      await page.waitForTimeout(400);
      need((await dialog.isVisible()) && (await online()).bookingKey === key, "the second tap of a double tap answered");
      await reply(dialog.getByRole("button", { name: "Cambiar clave" }));
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction((old) => document.querySelector("#ob-key").value !== old, key);
      await show(page.locator("#ob-key"));
    });
    let guestPage;
    await step("the old page is gone and the new one opens", async () => {
      const { bookingKey } = await online();
      guestPage = `${WEB}/w/${bookingKey}`;
      need((await visit(`${WEB}/w/${key}`)).status === 404, "the old one opens");
      need((await visit(guestPage)).status === 200, "the new one does not");
    });

    /** Taps a switch, saves, and finds it like that after a reload. */
    const turn = async (id, on, name) => {
      await page.locator(id).tap();
      await save(name);
      await page.reload();
      await show(page.locator(id));
      need((await isOn(id)) === on, `the switch is ${on ? "off" : "on"} after a reload`);
    };
    await step("stop taking bookings", async () => {
      await tab("General").tap();
      await turn("#enabled", false, "Guardar ajustes");
    });
    await step("the server takes none, and the guest finds no booking page", async () => {
      need((await config()).enabled === false, "it takes bookings");
      need((await online()).enabled, "the booking page was turned off too");
      need((await visit(guestPage)).status === 404, "the page opens");
    });
    await step("take them again", async () => {
      await turn("#enabled", true, "Guardar ajustes");
    });
    await step("the server takes them, and the guest finds the page", async () => {
      need((await config()).enabled, "it takes none");
      need((await visit(guestPage)).status === 200, "the page does not open");
    });
    await step("turn the booking page off", async () => {
      await tab("En línea").tap();
      await turn("#ob-enabled", false, "Guardar reserva en línea");
    });
    await step("the server has the page off, and the guest does not find it", async () => {
      need((await online()).enabled === false, "it is on");
      need((await config()).enabled, "the restaurant stopped taking bookings too");
      need((await visit(guestPage)).status === 404, "the page opens");
    });
    await step("take the public profile down", async () => {
      await turn("#pp-enabled", false, "Guardar perfil público");
    });
    await step("the server has the profile off, and its address answers nothing", async () => {
      need((await read(`${V}/public-profile`)).publicProfileEnabled === false, "it is on");
      need((await visit(profileUrl)).status === 404, "it can be read");
    });
  };

  await { general, online: onlineSection }[pass]();
}, { signIn: false });
