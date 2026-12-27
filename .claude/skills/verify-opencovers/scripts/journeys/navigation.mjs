// Signing in, every screen of the sidebar, what survives a reload, the chosen venue of two tabs and of two accounts
// with two venues each, the dark theme, English, a server that does not answer, the menu of a phone and signing out.
import { run, WEB } from "../harness.mjs";
import { ownVenue, PASSWORD, send } from "../own-venue.mjs";

const SCREENS = ["Agenda", "Previo al servicio", "Plano de sala", "Disponibilidad", "Lista de espera", "Clientes", "Ritmo", "Ajustes", "Equipo", "Servicio"];
const SERVER_DOWN = "No se puede conectar con el servidor.";
const NOT_YOURS = "Ese local no está disponible para tu cuenta.";
const NOW_IN = "Ahora estás en";
const need = (ok, message) => { if (!ok) throw new Error(message); };
const venueInAddress = (page) => new URL(page.url()).searchParams.get("venue");
// The event cursor of each venue stays after signing out, as the privacy page says of it.
const browserKeeps = (page) => page.evaluate(() => {
  const local = Object.entries(localStorage).filter(([key]) => !key.startsWith("oc-events-cursor:"));
  return JSON.stringify([local, { ...sessionStorage }, location.href, document.cookie]);
});
const accountId = async (page) => (await (await page.context().request.get(`${WEB}/api/auth/get-session`)).json()).user.id;

/** Signs `who` up on a device of their own and gives them two restaurants, the second one later by name. */
async function twoVenues(person, who) {
  const page = await person();
  const first = await ownVenue(page, who);
  const second = `${first.name} bis`;
  const made = await send(page.context(), "POST", "/v1/venues", { name: second, timezone: "Europe/Madrid" });
  need(made.status < 300, `the second venue of ${who}: ${made.status}`);
  return { page, email: first.email, names: [first.name, second] };
}

await run("navigation", async ({ page, person, step }) => {
  const nav = page.getByRole("navigation", { name: "Principal" });
  const heading = (name) => page.getByRole("heading", { name, exact: true, level: 1 });

  for (const screen of SCREENS) {
    await step(`open ${screen}`, async () => {
      await nav.getByRole("button", { name: screen, exact: true }).tap();
      await heading(screen).waitFor();
    });
  }
  await step("a reload keeps the screen", async () => {
    await nav.getByRole("button", { name: "Clientes", exact: true }).tap();
    await page.reload();
    await heading("Clientes").waitFor();
    need((await nav.getByRole("button", { name: "Clientes", exact: true }).getAttribute("aria-current")) === "page", "the sidebar marks another screen");
  });
  const a = await twoVenues(person, "local-a");
  const b = await twoVenues(person, "local-b");
  const device = a.page;
  const selectorOf = (tab) => tab.getByRole("combobox", { name: "Local" });
  const shows = (name, tab = device) => selectorOf(tab).filter({ hasText: new RegExp(`${name}$`) }).waitFor();
  const choose = async (name, tab = device) => {
    await selectorOf(tab).tap();
    await tab.getByRole("option", { name, exact: true }).tap();
    await shows(name, tab);
  };
  const signOut = async (tab = device) => {
    await tab.locator("header button").last().tap();
    await tab.getByRole("menuitem", { name: "Cerrar sesión" }).tap();
    await tab.locator("#signin-email").waitFor();
  };
  const signIn = async (email, tab = device) => {
    await tab.fill("#signin-email", email);
    await tab.fill("#signin-password", PASSWORD);
    await tab.locator("button[type=submit]").tap();
    await tab.locator("#signin-email").waitFor({ state: "detached" });
  };
  for (const [size, viewport] of [["tablet", { width: 1180, height: 820 }], ["phone", { width: 390, height: 844 }]]) {
    await step(`on a ${size} a reload keeps the chosen venue`, async () => {
      await device.setViewportSize(viewport);
      await device.goto(WEB);
      await choose(a.names[1]);
      await device.reload();
      await shows(a.names[1]);
    }, { on: device });
    await step(`on a ${size} each tab keeps its venue when it is reloaded`, async () => {
      const other = await device.context().newPage();
      await other.setViewportSize(viewport);
      await other.goto(WEB);
      await choose(a.names[0], other);
      await device.reload();
      await shows(a.names[1]);
      await other.reload();
      await shows(a.names[0], other);
      await other.close();
    }, { on: device });
    await step(`on a ${size} the same person signing back in from another tab stays on the tab's venue`, async () => {
      const other = await device.context().newPage();
      await other.setViewportSize(viewport);
      await other.goto(WEB);
      await choose(a.names[0], other);
      await signOut(other);
      await device.locator("#signin-email").waitFor();
      await signIn(a.email, other);
      // A tab reads the session again when the person comes back to it.
      await device.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await shows(a.names[1]);
      need((await device.getByText(NOW_IN).count()) === 0, "it says a venue was opened for them");
      await other.close();
    }, { on: device });
    await step(`on a ${size} signing out leaves nothing of the account in the browser`, async () => {
      const id = await accountId(device);
      const venue = venueInAddress(device);
      need(venue, "the address names no venue");
      need(!(await browserKeeps(device)).includes(id), "the browser keeps the account id while signed in");
      await signOut();
      const kept = await browserKeeps(device);
      need(!kept.includes(id), "the browser keeps the account id after signing out");
      need(!kept.includes(venue), "the browser keeps the venue after signing out");
      await device.goBack().catch(() => {});
      await device.goto(WEB);
      await device.locator("#signin-email").waitFor();
    }, { on: device });
    await step(`on a ${size} another account gets its own first venue, and keeps its choice too`, async () => {
      await signIn(b.email);
      await shows(b.names[0]);
      await device.getByText(`${NOW_IN} ${b.names[0]}.`).waitFor();
      await choose(b.names[1]);
      await device.getByText(NOW_IN).waitFor({ state: "detached" });
      await device.reload();
      await shows(b.names[1]);
    }, { on: device });
    await step(`on a ${size} an account that takes over without signing out does not get the last one's venue`, async () => {
      const taken = await send(device.context(), "POST", "/api/auth/sign-in/email", { email: a.email, password: PASSWORD });
      need(taken.status < 300, `sign in: ${taken.status}`);
      await device.reload();
      await shows(a.names[0]);
      await device.getByText(NOT_YOURS).waitFor();
    }, { on: device });
  }
  await step("the dark theme stays after a reload", async () => {
    const dark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
    await page.getByRole("button", { name: "Cambiar a tema oscuro" }).tap();
    await page.reload();
    await heading("Clientes").waitFor();
    need(await dark(), "the page is not dark");
  });
  await step("and back to the light one", async () => {
    await page.getByRole("button", { name: "Cambiar a tema claro" }).tap();
    await page.getByRole("button", { name: "Cambiar a tema oscuro" }).waitFor();
  });
  const language = async (from, to) => {
    await page.getByRole("button", { name: from }).tap();
    await page.getByRole("menuitem", { name: to, exact: true }).tap();
  };
  await step("in English after a reload", async () => {
    await language(/^es · /, "English");
    await page.reload();
    await heading("Guests").waitFor();
  });
  await step("and back to Spanish", async () => {
    await language(/^en · /, "Español");
    await heading("Clientes").waitFor();
  });
  const noAnswer = (url) => /^\/(api|v1)\//.test(url.pathname);
  await step("a server that stops answering is said on the screen", async () => {
    await page.route(noAnswer, (route) => route.abort());
    await nav.getByRole("button", { name: "Agenda", exact: true }).tap();
    await page.getByRole("alert").filter({ hasText: SERVER_DOWN }).waitFor();
  });
  await step("a reload without a server says so, and works again when it is back", async () => {
    await page.reload();
    await heading("No podemos conectar con el servidor").waitFor();
  });
  await step("the app comes back with the server", async () => {
    await page.unroute(noAnswer);
    await page.getByRole("button", { name: "Reintentar" }).tap();
    await heading("Agenda").waitFor();
    await page.getByRole("alert").filter({ hasText: SERVER_DOWN }).waitFor({ state: "detached" });
  });
  await step("an address with nothing says so", async () => {
    await page.goto(`${WEB}/no-such-page`);
    await heading("Página no encontrada").waitFor();
  });
  await step("on a phone the menu opens and goes to a screen", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(WEB);
    await page.getByRole("button", { name: "Abrir menú" }).tap();
    await page.getByRole("dialog").getByRole("button", { name: "Agenda", exact: true }).tap();
    await heading("Agenda").waitFor();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    need(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the agenda scrolls sideways");
  });
  await step("sign out, and a reload stays signed out", async () => {
    await page.locator("header button").last().tap();
    await page.getByRole("menuitem", { name: "Cerrar sesión" }).tap();
    await page.locator("#signin-email").waitFor();
    await page.reload();
    await page.locator("#signin-email").waitFor();
  });
});
