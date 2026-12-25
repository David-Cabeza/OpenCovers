// The public site as a visitor walks it: every page that the build has, by its links, then the menu of a phone. It builds apps/site and serves the build; nothing outside this machine is asked.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, run } from "../harness.mjs";
import { PORTS } from "../instance.mjs";

const app = path.join(ROOT, "apps/site");
execFileSync("pnpm", ["--filter", "@opencovers/site", "build"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
const built = Date.now();
const { preview } = await import(pathToFileURL(createRequire(path.join(app, "package.json")).resolve("vite")).href);
await preview({ root: app, preview: { port: PORTS.site, strictPort: true } });
const SITE = `http://localhost:${PORTS.site}`;

// scripts/story-html.mjs leaves these three out of the page on purpose.
const areas = JSON.parse(readFileSync(path.join(app, "status.json"), "utf8")).areas.filter((a) => !["operations", "community", "venues"].includes(a.id));
const need = (ok, message) => { if (!ok) throw new Error(message); };

await run("site", async ({ page, step, answer }) => {
  // The page reveals itself as it is scrolled. With reduced motion it is complete at once, so a screenshot shows it.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/*", (route) => (route.request().url().startsWith(SITE) ? route.continue() : route.abort()));
  const title = (name) => page.getByRole("heading", { name, exact: true, level: 1 });
  const menu = page.locator("header .links");
  const footer = page.locator("footer");
  const opened = new Set();
  page.on("framenavigated", (frame) => frame === page.mainFrame() && opened.add(new URL(frame.url()).pathname));
  const open = async (link, heading) => {
    await link.click();
    await title(heading).waitFor();
  };
  const fits = async () => need(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${page.url()} scrolls sideways`);

  await step("the home page says what it is", async () => {
    await page.goto(SITE);
    await title("Tu libro de reservas es tuyo").waitFor();
    await page.getByRole("link", { name: "Ver cómo funciona" }).waitFor();
    await fits();
  });
  await step("the menu opens the features", async () => {
    await menu.getByRole("link", { name: "Funciones", exact: true }).click();
    await page.waitForURL(`${SITE}/funciones/`);
    await page.locator("video").first().waitFor({ state: "attached" });
  });
  await step("every clip and picture of the features is served", async () => {
    const files = await page.evaluate(() => [...document.querySelectorAll("video, video source, img")].flatMap((el) => [el.src, el.poster, el.dataset?.src]).filter(Boolean));
    need(files.length > 0, "no clip or picture");
    const answers = [];
    for (const file of new Set(files)) {
      const res = await page.request.head(file);
      answers.push(`${res.status()} ${file.slice(SITE.length)}`);
    }
    answer("HEAD of each", answers.join("\n"));
    need(answers.every((line) => line.startsWith("200 ")), "a file is missing");
  });
  await step("the menu opens the page for developers", async () => {
    await open(menu.getByRole("link", { name: "Desarrolladores", exact: true }), "Si programas, compruébalo");
    await fits();
  });
  await step("the state page lists the areas of status.json", async () => {
    await open(menu.getByRole("link", { name: "Estado", exact: true }), "Dónde estamos hoy");
    // Its "Lo que le falta" list is folded, so what is read is the text of the page and not only what shows.
    const text = await page.locator("#state").textContent();
    const missing = areas.map((a) => a.es.area).filter((area) => !text.toLowerCase().includes(area.toLowerCase()));
    need(missing.length === 0, `not listed: ${missing.join(", ")}`);
  });
  await step("the roadmap opens", async () => {
    await menu.getByRole("link", { name: "Hoja de ruta", exact: true }).click();
    await page.waitForURL(`${SITE}/hoja-de-ruta/`);
    await page.getByRole("heading", { level: 1 }).waitFor();
  });
  await step("the menu opens La Brigada", async () => {
    await menu.getByRole("link", { name: "La Brigada", exact: true }).click();
    await page.waitForURL(`${SITE}/brigada/`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await fits();
  });
  await step("the header opens the page for restaurants", async () => {
    await page.locator("header .barcta").getByRole("link", { name: "OpenCovers Cloud" }).click();
    await page.waitForURL(`${SITE}/restaurantes/`);
    await title("OpenCovers Cloud").waitFor();
    await fits();
  });
  await step("the menu opens Contacto", async () => {
    await open(menu.getByRole("link", { name: "Contacto", exact: true }), "Contacto");
  });
  await step("the footer opens the English page", async () => {
    await open(footer.getByRole("link", { name: "English" }), "Your reservation book is yours");
    await fits();
  });
  for (const [link, heading] of [["Privacidad", "Política de privacidad"], ["Condiciones", "Condiciones de uso de la demo"], ["Aviso legal", "Aviso legal y cookies"]]) {
    await step(`the footer opens ${heading}`, async () => {
      await page.goto(SITE);
      await open(footer.getByRole("link", { name: link, exact: true }), heading);
    });
  }
  await step("every link of the menu and the footer answers", async () => {
    await page.goto(`${SITE}/funciones/`);
    const links = await page.locator("header a, footer a").evaluateAll((all) => all.map((a) => a.href));
    const answers = [];
    for (const link of new Set(links.filter((l) => l.startsWith(SITE)))) {
      const res = await page.request.get(link);
      answers.push(`${res.status()} ${link.slice(SITE.length)}`);
    }
    answer("GET of each", answers.join("\n"));
    need(answers.length > 5 && answers.every((line) => line.startsWith("200 ")), "a link is broken");
  });
  await step("on a phone the menu opens and goes to a page", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(SITE);
    await page.locator("header summary").click();
    await open(page.locator("header details").getByRole("link", { name: "Estado", exact: true }), "Dónde estamos hoy");
    await fits();
  });
  await step("the page for a wrong address opens", async () => {
    await page.goto(`${SITE}/404.html`);
    await page.getByRole("link", { name: "Volver al inicio" }).waitFor();
  });
  await step("this walk opened every page of the build", async () => {
    const pages = readdirSync(path.join(app, "dist"), { recursive: true }).filter((file) => file.endsWith(".html"));
    const missed = pages.map((file) => `/${file.replace(/(^|\/)index\.html$/, "$1")}`).filter((page) => !opened.has(page));
    answer("pages of the build", pages.sort().join("\n"));
    need(missed.length === 0, `not opened: ${missed.join(", ")}`);
  });
  // Under 1361 px the header folds its links into the menu.
}, { builds: { "apps/site/dist": built }, signIn: false, touch: false, viewport: { width: 1440, height: 900 } });
