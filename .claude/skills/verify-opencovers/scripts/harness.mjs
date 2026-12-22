// Shared driver: a tablet (or other) browser with real touch events, evidence folder, pass/fail steps.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
export const ROOT = execFileSync("git", ["-C", here, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const state = path.join(tmpdir(), `verify-${path.basename(ROOT).replace(/[^a-zA-Z0-9]/g, "_")}`);
const env = Object.fromEntries(readFileSync(path.join(state, "env"), "utf8").trim().split("\n").map((l) => l.split("=")));
export const WEB = `http://localhost:${env.WEB_PORT}`;
export const API = `http://localhost:${env.API_PORT}`;
export const seedLog = () => readFileSync(path.join(state, "seed.log"), "utf8");
const { chromium } = createRequire(path.join(ROOT, "apps/site/package.json"))("playwright-core");

export async function run(journey, body, { viewport = { width: 1180, height: 820 }, touch = true, signIn = true } = {}) {
  const dir = path.join(ROOT, ".audit/verify", `${new Date().toISOString().replace(/[:.]/g, "-")}-${journey}`);
  mkdirSync(dir, { recursive: true });
  const log = (line) => { console.log(line); appendFileSync(path.join(dir, "steps.log"), `${line}\n`); };
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, locale: "es-ES", acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  let n = 0;
  const shot = async (name) => page.screenshot({ path: path.join(dir, `${String(++n).padStart(2, "0")}-${name}.png`) });
  const step = async (name, fn) => {
    try {
      await fn();
      await shot(name.replace(/[^a-z0-9]+/gi, "-").toLowerCase());
      log(`PASS ${name}`);
    } catch (e) {
      await shot("failed").catch(() => {});
      log(`FAIL ${name}: ${e.message.split("\n")[0]}`);
      throw e;
    }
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
    await body({ page, step, log, finger, center, dir });
    await step("no page errors", async () => { if (errors.length) throw new Error(errors.join(" | ")); });
  } catch (e) {
    failed = true;
    writeFileSync(path.join(dir, "error.txt"), String(e.stack ?? e));
  } finally {
    await browser.close();
  }
  log(`${failed ? "FAILED" : "PASSED"} ${journey} — evidence in ${dir}`);
  process.exit(failed ? 1 : 0);
}
