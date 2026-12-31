// Shared driver: a tablet (or other) browser with real touch events, evidence folder, pass/fail steps.
import { writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openRecorrido } from "./evidence.mjs";
import { findOwner, readState, ROOT, STATE } from "./instance.mjs";
import { readMap } from "./map.mjs";
import { redact } from "./secrets.mjs";
import { stepper } from "./step.mjs";

export { ROOT };
// The state can be that of a killed `up`, whose servers still answer: only a live `up` or `run` vouches for its ports.
const owner = await findOwner();
owner?.socket.destroy();
const state = readState();
if (!owner || !state) throw new Error("no up or run of this worktree is ready: run verify.sh up. After a kill -9 it says which port is taken and how to find what holds it");
export const WEB = `http://localhost:${state.webPort}`;
export const API = `http://localhost:${state.apiPort}`;
export const seedLog = () => readFileSync(path.join(STATE, "seed.log"), "utf8");
const { chromium } = createRequire(path.join(ROOT, "apps/site/package.json"))("playwright-core");
// The `chrome` channel finds the installed Google Chrome on macOS and on Linux.
export const launch = (options) => chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }), args: ["--no-sandbox"], ...options });
/** Playwright turns off the pages a browser keeps in memory for Back. A person's browser has them. */
export const KEEPS_PAGES = { ignoreDefaultArgs: ["--disable-back-forward-cache"] };

/**
 * Lets a turn of the clock go by when it is less than `seconds` away, so that it does not come in the middle of what
 * follows. The turn is the day change of a restaurant, at 05:00 in Madrid, when the screens of tonight leave what was
 * booked before it, or, with `every: 15`, each quarter of an hour. `seconds` is one and a half times the longest that
 * what follows took in 54 runs on GitHub: measure it again when it grows.
 */
export async function clearOfTurn(seconds, { every = 24 * 60 } = {}) {
  const [h, m, s] = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", timeStyle: "medium" }).format(Date.now()).split(":").map(Number);
  const left = every * 60 - (((h + 19) * 3600 + m * 60 + s) % (every * 60));
  if (left > seconds) return;
  console.log(`     waiting ${left + 1} s for the clock to turn`);
  await sleep((left + 1) * 1000);
}

/** The function the map gives this journey file, and how it is walked. */
function walked() {
  const file = path.basename(process.argv[1]);
  const found = Object.entries(readMap().journeys).find(([, entry]) => entry.journey === file);
  if (!found) throw new Error(`no function of journeys.json is walked by ${file}: add it there and to mapa.json`);
  return { funcion: found[0], ...found[1] };
}

/** `builds`: folders of built files that the journey itself serves, each with the time its build ended. */
export async function run(journey, body, { viewport = { width: 1180, height: 820 }, touch = true, signIn = true, builds = {} } = {}) {
  const { funcion, passes = [], limits } = walked();
  const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
  // `verify.sh run` gives all its journeys one folder, with one inside for each function.
  const dir = process.env.VERIFY_EVIDENCE
    ? path.join(process.env.VERIFY_EVIDENCE, funcion)
    : path.join(ROOT, ".audit/verify", `${stamp()}-${journey}`);
  // `guests-phone` is the pass `phone` of `guests.mjs`.
  const pass = passes.find((name) => journey === `${path.basename(process.argv[1], ".mjs")}-${name.replace(" ", "-")}`);
  const evidence = openRecorrido({ dir, root: ROOT, funcion, pass, passes, limits, served: { ...state, builds: { ...state.builds, ...builds } } });
  const log = (said) => {
    const line = redact(said);
    console.log(line);
    appendFileSync(path.join(dir, "steps.log"), `${line}\n`);
  };
  const browser = await launch();
  const errors = [];
  /** A page with a session of its own. Its errors fail "no page errors", whoever it belongs to. */
  const person = async () => {
    const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, locale: "es-ES", acceptDownloads: true });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    return page;
  };
  const page = await person();
  const { step, answer } = stepper({ page, evidence, log });

  // With the signed-in browser's session. `read` is for the step that reads a result back: what it is answered is its
  // evidence.
  const get = async (route) => {
    const res = await page.request.get(`${WEB}${route}`);
    if (!res.ok()) throw new Error(`GET ${route}: ${res.status()}`);
    return res.json();
  };
  const read = async (route) => {
    const body = await get(route);
    answer(`GET ${route}`, body);
    return body;
  };

  const cdp = await page.context().newCDPSession(page);
  const point = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const center = async (locator) => {
    const b = await locator.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  // A finger: down, optional hold, move in steps, stop, up. Without the stop Chrome on Linux takes it for a flick and
  // gives no click for the next tap.
  const finger = async (from, to, { hold = 0 } = {}) => {
    await point("touchStart", from.x, from.y);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= 8; i++) await point("touchMove", from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
    await page.waitForTimeout(150);
    await point("touchEnd");
  };

  // A double tap in one place. `gap` is how long the finger is off the screen.
  const twice = async ({ x, y }, gap) => {
    await point("touchStart", x, y);
    await point("touchEnd");
    await page.waitForTimeout(gap);
    await point("touchStart", x, y);
    await point("touchEnd");
  };
  // Answers a question as a person does, after reading it: the app takes no touch that comes before
  // (apps/web/src/hooks/use-read-first.ts).
  const reply = async (button) => {
    await button.waitFor();
    await button.page().waitForTimeout(700);
    await button.tap();
  };

  // The "Deshacer" of the last message.
  // The message before leaves a frame after the new one comes, so for a moment there are two.
  const undo = async () => {
    await page.waitForFunction(() => document.querySelectorAll("[data-sonner-toast][data-removed=false] [data-action]").length === 1);
    await page.locator("[data-sonner-toast][data-removed=false]").getByRole("button", { name: "Deshacer", exact: true }).tap();
  };

  let failed = false;
  try {
    if (signIn) {
      await step("sign in", async () => {
        await page.goto(WEB);
        await page.fill("#signin-email", "demo@opencovers.test");
        await page.fill("#signin-password", "demo-password-123");
        // A tap, not a click: a click leaves the mouse over the next screen, and hover marks tables.
        const submit = page.locator("button[type=submit]");
        await (touch ? submit.tap() : submit.click());
        // Signed in once the form is gone; works at any width.
        await page.locator("#signin-email").waitFor({ state: "detached" });
      });
    }
    await body({ page, person, step, log, answer, get, read, finger, twice, center, reply, undo, dir });
    // A journey that only talks to the API never opens a page.
    if (page.url() !== "about:blank") await step("no page errors", async () => { if (errors.length) throw new Error(errors.join(" | ")); });
  } catch (e) {
    failed = true;
    writeFileSync(path.join(dir, "error.txt"), redact(String(e.stack ?? e)));
  } finally {
    await browser.close();
  }
  const result = evidence.close(!failed);
  log(`${failed ? "FAILED" : "PASSED"} ${journey} — evidence in ${dir}`);
  log(`recorrido ${funcion}: ${result.resultado}${result.limpio ? "" : ` (limpio: false, not evidence of any commit${result.written.length ? `; written since up: ${result.written.slice(0, 5).join(", ")}` : ""})`} sha256 ${result.sha256}`);
  process.exit(failed ? 1 : 0);
}
