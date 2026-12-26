// A restaurant for one walk alone, with an admin of its own: a walk of the settings changes them for good, and the
// others need the seeded restaurant as it is.
import { WEB } from "./harness.mjs";

export const PASSWORD = "recorrido-123";
export const need = (ok, message) => { if (!ok) throw new Error(message); };
/** Told apart from the last run of the same `up`. */
export const RUN = Date.now().toString(36).slice(-6);
export const emailOf = (who) => `${who}.${RUN}@example.com`;

/** Writes with the session of a browser context, and gives the status and the body. */
export async function send(context, method, route, body) {
  const res = await context.request.fetch(`${WEB}${route}`, { method, headers: { origin: WEB }, ...(body && { data: body }) });
  return { status: res.status(), body: await res.json().catch(() => null) };
}

/** Signs `page` up as `who` and gives it a restaurant: its id, its route and a writer for what is not under proof. */
export async function ownVenue(page, who, { config, tables = [], services = [] } = {}) {
  const context = page.context();
  const ok = async (method, route, body) => {
    const res = await send(context, method, route, body);
    need(res.status < 300, `${method} ${route}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const email = emailOf(who);
  const name = `Prueba ${who} ${RUN}`;
  await ok("POST", "/api/auth/sign-up/email", { name: `Admin ${who}`, email, password: PASSWORD });
  const { venue } = await ok("POST", "/v1/venues", { name, timezone: "Europe/Madrid" });
  const V = `/v1/venues/${venue.id}`;
  for (const service of services) await ok("POST", `${V}/services`, service);
  for (const { x, y, ...table } of tables) {
    await ok("POST", `${V}/tables`, table);
    await ok("PATCH", `${V}/tables/${table.id}`, { x, y });
  }
  if (config) await ok("PUT", `${V}/config`, config);
  return { id: venue.id, V, name, email };
}

/**
 * Keeps what a "copy" button copies in the page, and not in the clipboard of the machine, which its owner is using.
 * Call it before the page is opened.
 */
export async function ownClipboard(page) {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async (text) => { window.copied = text; };
  });
  return () => page.evaluate(() => window.copied);
}

/** Brings something to the middle of the screen, away from the bars that stay at its edges, so the screenshot has it. */
export async function show(locator) {
  await locator.waitFor();
  await locator.evaluate((el) => el.scrollIntoView({ block: "center" }));
}

/** Writes "…" over a secret in the page, so that no screenshot holds it. */
export const hide = (page, secret) =>
  page.evaluate((secret) => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) texts.currentNode.data = texts.currentNode.data.replaceAll(secret, "…");
  }, secret);
