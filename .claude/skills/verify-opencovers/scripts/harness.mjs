// Shared driver: a tablet (or other) browser with real touch events, evidence folder, pass/fail steps.
import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { openRecorrido } from "./evidence.mjs";
import { findOwner, readState, ROOT, STATE } from "./instance.mjs";
import { readMap } from "./map.mjs";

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
export const launch = () => chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }), args: ["--no-sandbox"] });

/** The function the map gives this journey file, and how it is walked. */
function walked() {
  const file = path.basename(process.argv[1]);
  const found = Object.entries(readMap().journeys).find(([, entry]) => entry.journey === file);
  if (!found) throw new Error(`no function of journeys.json is walked by ${file}: add it there and to mapa.json`);
  return { funcion: found[0], ...found[1] };
}

export async function run(journey, body, { viewport = { width: 1180, height: 820 }, touch = true, signIn = true } = {}) {
  const { funcion, passes = [], not_tested: notTested } = walked();
  const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
  // `verify.sh run` gives all its journeys one folder, with one inside for each function.
  const dir = process.env.VERIFY_EVIDENCE
    ? path.join(process.env.VERIFY_EVIDENCE, funcion)
    : path.join(ROOT, ".audit/verify", `${stamp()}-${journey}`);
  // `guests-phone` is the pass `phone` of `guests.mjs`.
  const pass = passes.find((name) => journey === `${path.basename(process.argv[1], ".mjs")}-${name.replace(" ", "-")}`);
  const evidence = openRecorrido({ dir, root: ROOT, funcion, pass, passes, notTested, served: state });
  const log = (line) => { console.log(line); appendFileSync(path.join(dir, "steps.log"), `${line}\n`); };
  const browser = await launch();
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, locale: "es-ES", acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // What a step was answered, for what no screen shows: then the answer is its evidence, and not a screenshot.
  let answers = [];
  const answer = (what, value) => answers.push(`${what}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n`);
  const keep = async (name, ok, why) => {
    const text = [...answers, ...(why ? [why] : [])];
    const image = answers.length ? null : await page.screenshot().catch(() => null);
    if (image) evidence.step(name, ok, image, "png");
    else evidence.step(name, ok, `${text.join("\n") || "no screen to show"}\n`, "txt");
  };
  const step = async (name, fn) => {
    answers = [];
    try {
      await fn();
      await keep(name, true);
      log(`PASS ${name}`);
    } catch (e) {
      const why = e.message.split("\n")[0];
      await keep(name, false, why);
      log(`FAIL ${name}: ${why}`);
      throw e;
    }
  };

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

  const cdp = await context.newCDPSession(page);
  const point = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const center = async (locator) => {
    const b = await locator.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  // A finger: down, optional hold, move in steps, up.
  const finger = async (from, to, { hold = 0 } = {}) => {
    await point("touchStart", from.x, from.y);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= 8; i++) await point("touchMove", from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
    await point("touchEnd");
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
    await body({ page, step, log, answer, get, read, finger, center, dir });
    // A journey that only talks to the API never opens a page.
    if (page.url() !== "about:blank") await step("no page errors", async () => { if (errors.length) throw new Error(errors.join(" | ")); });
  } catch (e) {
    failed = true;
    writeFileSync(path.join(dir, "error.txt"), String(e.stack ?? e));
  } finally {
    await browser.close();
  }
  const result = evidence.close(!failed);
  log(`${failed ? "FAILED" : "PASSED"} ${journey} — evidence in ${dir}`);
  log(`recorrido ${funcion}: ${result.resultado}${result.limpio ? "" : " (limpio: false, not evidence of any commit)"} sha256 ${result.sha256}`);
  process.exit(failed ? 1 : 0);
}
