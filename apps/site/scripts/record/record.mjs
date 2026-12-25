// Records one clip per scene of scenes.mjs against a local app with the demo restaurant.
// How to prepare the app and run this: ../../FEATURES.md.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { scenes } from "./scenes.mjs";

const APP = process.env.APP ?? "http://localhost:5173";
const OUT = new URL("../../public/features/", import.meta.url).pathname;
// --mobile records the same scenes in a narrow window at twice the pixel density, as <id>.m.mp4.
const mobile = process.argv.includes("--mobile");
const SIZE = mobile ? { width: 800, height: 1200 } : { width: 1024, height: 640 };
const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "oc-record-"));

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
  args: mobile ? ["--force-device-scale-factor=2"] : [],
});
const base = { locale: "es-ES", viewport: mobile ? null : SIZE };

// Only a real window keeps the pixel density in the recording, so the window is sized until the page is 400x600.
const narrow = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  const resize = (width, height) => cdp.send("Browser.setWindowBounds", { windowId, bounds: { width, height } });
  await resize(400, 700);
  await page.waitForTimeout(200);
  const [w, h] = await page.evaluate(() => [innerWidth, innerHeight]);
  await resize(400 + 400 - w, 700 + 600 - h);
};

// Signing in happens off camera.
const login = await browser.newContext({ ...base, viewport: { width: 1024, height: 640 } });
const lp = await login.newPage();
await lp.goto(APP);
await lp.locator("input[type=email]").fill("demo@opencovers.test");
await lp.locator("input[type=password]").fill("demo-password-123");
await lp.locator("button[type=submit]").click();
await lp.getByRole("button", { name: "Agenda", exact: true }).waitFor();
const storageState = await login.storageState();
await lp.goto(`${APP}/?view=setup&section=online`);
await lp.waitForTimeout(1500);
const widget = (await lp.evaluate(() => document.body.innerHTML.match(/\/w\/pk_[\w-]+/)?.[0])) ?? "";
await login.close();

// A dot that follows the pointer, so the viewer sees where the click lands.
const cursor = () =>
  addEventListener("DOMContentLoaded", () => {
    const d = document.createElement("div");
    d.style.cssText = "position:fixed;z-index:99999;width:22px;height:22px;margin:-11px;border-radius:50%;background:rgba(14,124,90,.45);border:2px solid #0e7c5a;pointer-events:none;left:-50px;top:-50px;transition:left .35s,top .35s";
    document.body.appendChild(d);
    addEventListener("pointermove", (e) => Object.assign(d.style, { left: `${e.clientX}px`, top: `${e.clientY}px` }), true);
  });

let failed = 0;
for (const scene of scenes.filter((s) => only.length === 0 || only.includes(s.id))) {
  const context = await browser.newContext({ ...base, storageState, recordVideo: { dir: work, size: SIZE } });
  await context.addInitScript(cursor);
  const started = Date.now();
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (mobile) await narrow(page);
  const wait = (ms) => page.waitForTimeout(ms);
  const point = async (target) => {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wait(500);
  };
  const h = {
    APP,
    widget,
    wait,
    point,
    click: async (target) => (await point(target), await target.click(), await wait(700)),
    type: async (target, text) => (await h.click(target), await page.keyboard.type(text, { delay: 55 })),
    show: async (target) => (await target.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "smooth" })), await wait(900)),
    view: async (name) => {
      await page.goto(`${APP}/?view=${name}`);
      await page.locator("main h1").first().waitFor();
      await wait(900);
    },
    date: (days) => new Date(Date.now() + days * 864e5).toLocaleDateString("sv"),
  };
  try {
    await scene.setup(page, h);
    const from = (Date.now() - started) / 1000;
    await wait(600);
    await scene.run(page, h);
    await wait(2200);
    const video = page.video();
    await context.close();
    const name = mobile ? `${scene.id}.m` : scene.id;
    const mp4 = join(OUT, `${name}.mp4`);
    const ffmpeg = (...args) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args]);
    ffmpeg("-ss", from.toFixed(2), "-i", await video.path(), "-an", "-c:v", "libx264", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4);
    ffmpeg("-sseof", "-0.4", "-i", mp4, "-frames:v", "1", "-c:v", "libwebp", join(OUT, `${name}.webp`));
    console.log("ok  ", scene.id);
  } catch (error) {
    failed++;
    await page.screenshot({ path: join(OUT, `../../scripts/record/${scene.id}.failed.png`) }).catch(() => {});
    await context.close();
    console.log("FAIL", scene.id, error.message.split("\n")[0]);
  }
}
await browser.close();
rmSync(work, { recursive: true, force: true });
process.exitCode = failed ? 1 : 0;
