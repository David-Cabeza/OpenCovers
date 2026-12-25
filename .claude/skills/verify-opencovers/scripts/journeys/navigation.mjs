// Signing in, every screen of the sidebar, what survives a reload, the dark theme, English, a server that does not
// answer, the menu of a phone and signing out.
import { run, WEB } from "../harness.mjs";

const SCREENS = ["Agenda", "Previo al servicio", "Plano de sala", "Disponibilidad", "Lista de espera", "Clientes", "Ritmo", "Ajustes", "Equipo", "Servicio"];
const SERVER_DOWN = "No se puede conectar con el servidor.";
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("navigation", async ({ page, step }) => {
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
