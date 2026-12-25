// What every browser test starts from: a venue of its own made over the HTTP API, and a guest whose page is watched
// for errors. This folder is Apache-2.0 like the widget, so it talks to the API and imports none of it.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { expect, test as base, type APIRequestContext, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { addDays } from "../src/dates";
import { translator } from "../src/messages";

export const t = translator("es");

export interface Reservation {
  date: string;
  time: string;
  partySize: number;
  status: string;
  commentary: string;
  guest: { name: string; contact: string };
}

export interface Venue {
  bookingKey: string;
  /** The date `n` days after the venue's current night, so no result depends on the hour a test runs at. */
  day(n: number): string;
  dayStatus(date: string, partySize: number): Promise<string>;
  /** Staff reads, the way to check what a guest's screen did. */
  agenda(date: string): Promise<Reservation[]>;
  waiting(date: string): Promise<{ guestName: string; guestContact: string; windowStart: string; windowEnd: string }[]>;
  /** A booking made by staff, to fill a day. */
  seat(date: string, time: string, partySize: number): Promise<void>;
  /** Staff issue a new link for the only booking of a day, which ends the ones its guest had. */
  reissueLink(date: string): Promise<void>;
}

export interface VenueOptions {
  openStart?: string;
  openEnd?: string;
  /** The `https` sites that may show the widget in a frame. */
  allowedOrigins?: string[];
}

/** One table for four, one service a day, online booking and the waitlist on. */
async function createVenue(
  request: APIRequestContext,
  origin: string,
  { openStart = "13:00", openEnd = "16:00", allowedOrigins = [] }: VenueOptions,
): Promise<Venue> {
  async function call(method: "get" | "post" | "put", path: string, data?: unknown) {
    const response = await request[method](path, {
      data,
      headers: { Origin: origin, "Idempotency-Key": randomUUID() },
    });
    expect(response.ok(), `${method.toUpperCase()} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
    return response.json();
  }

  await call("post", "/api/auth/sign-up/email", {
    email: `owner-${randomUUID()}@example.com`,
    password: "e2e-password-not-secret",
    name: "Marta Quiroga",
  });
  const { venue } = await call("post", "/v1/venues", { name: "La Taberna del Faro", timezone: "Europe/Madrid" });
  const staff = `/v1/venues/${venue.id}`;
  await call("post", `${staff}/services`, { name: "Servicio", openStart, openEnd, minPartySize: 1, maxPartySize: 4 });
  await call("post", `${staff}/tables`, { id: "1", name: "Mesa 1", seats: 4 });
  await call("put", `${staff}/config`, {
    enabled: true,
    noticeAddress: "avisos@example.invalid",
    notificationsChoice: "on",
  });
  const { bookingKey } = await call("put", `${staff}/online-booking`, {
    enabled: true,
    waitlistEnabled: true,
    minPartySize: 1,
    maxPartySize: 4,
    locale: "es",
    privacyNoticeUrl: "https://example.invalid/privacidad",
    controllerName: "Taberna del Faro (ficticia)",
    controllerContact: "privacidad@example.invalid",
    allowedOrigins,
  });
  const config = await call("get", `/v1/public/${bookingKey}`);

  return {
    bookingKey,
    day: (n) => addDays(config.currentNight, n),
    dayStatus: async (date, partySize) =>
      (await call("get", `/v1/public/${bookingKey}/days?from=${date}&days=1&partySize=${partySize}`)).days[0].status,
    agenda: async (date) => (await call("get", `${staff}/agenda?date=${date}`)).reservations,
    waiting: async (date) => (await call("get", `${staff}/waitlist?date=${date}`)).entries,
    reissueLink: async (date) => {
      const [{ id }] = (await call("get", `${staff}/agenda?date=${date}`)).reservations;
      await call("post", `${staff}/reservations/${id}/self-service-link`);
    },
    seat: async (date, time, partySize) => {
      await call("post", `${staff}/reservations`, {
        date,
        time,
        partySize,
        guest: { name: "Lucía Prado", contact: "lucia.prado@example.com", consent: "granted" },
      });
    },
  };
}

/** The day-of-month and month, which every engine writes the same way inside a longer date. */
export const dayAndMonth = (date: string) =>
  new Intl.DateTimeFormat("es", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/** A day of the strip. Its accessible name starts with the weekday and the number, and 12 days never repeat one. */
export const dayChip = (page: Page | FrameLocator, date: string) =>
  page
    .getByRole("group", { name: t("strip.label") })
    .getByRole("button", { name: new RegExp(`^\\S+ ${Number(date.slice(8))}, `) });

export function sentMail(): { kind: "mail" | "blocked"; to: string | string[]; subject?: string; text?: string; html?: string }[] {
  const file = process.env.E2E_MAILBOX!;
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export interface PowRun {
  url: string;
  start: number;
  first?: number;
  end?: number;
  solution?: string;
}

// Runs in every page before its own scripts. It serializes to the browser, so it uses nothing from this file.
function watchInPage() {
  const w = window as any;
  document.addEventListener("securitypolicyviolation", (e) =>
    w.ocReport(`CSP: ${e.violatedDirective} blocked ${e.blockedURI}`),
  );
  // Times each proof-of-work worker. A test may set `ocHold` to keep the answer back, as a slow phone would.
  const Real = window.Worker;
  w.ocRealWorker = Real;
  w.ocPow = [];
  w.Worker = class extends Real {
    run: { url: string; start?: number; first?: number; end?: number; solution?: string };
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.run = { url: String(url) };
      w.ocPow.push(this.run);
    }
    postMessage(message: unknown) {
      this.run.start = performance.now();
      super.postMessage(message);
    }
    set onmessage(handler: (event: MessageEvent) => void) {
      super.onmessage = (event: MessageEvent) => {
        this.run.first ??= performance.now();
        if (event.data.kind !== "done") return handler(event);
        this.run.end = performance.now();
        this.run.solution = event.data.solution;
        void Promise.resolve(w.ocHold).then(() => handler(event));
      };
    }
  };
}

// Runs in the page. What is wider than the window, sticks out of the box that holds it, or cuts its own text.
export function layoutProblems(width: number): string[] {
  const found: string[] = [];
  const nameOf = (el: Element) =>
    `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`;
  const page = document.documentElement.scrollWidth;
  if (page > width) found.push(`the page is ${page}px wide in a ${width}px window`);
  // What sits inside a box that clips or scrolls by itself, such as the day strip, cannot widen the page.
  const clipped = (el: Element) => {
    for (let box = el.parentElement; box; box = box.parentElement) {
      if (getComputedStyle(box).overflowX !== "visible") return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll("main *")) {
    if (clipped(el)) continue;
    const box = el.getBoundingClientRect();
    if (box.width === 0) continue;
    if (box.right > width + 0.5) found.push(`${nameOf(el)} ends at ${box.right}px`);
    if (el.matches("input:not([type=radio]), select, textarea, button, a")) {
      const over = box.right - el.parentElement!.getBoundingClientRect().right;
      if (over > 0.5) found.push(`${nameOf(el)} sticks ${over}px out of its box`);
    }
    if (el.matches("button") && el.scrollWidth > el.clientWidth + 1) found.push(`${nameOf(el)} cuts its text`);
  }
  return found;
}

export interface Guest {
  /** Everything that went wrong in any tab: page errors, console errors and CSP violations. */
  problems: string[];
  /** A tap on a touch screen, a click otherwise. */
  press(target: Locator): Promise<void>;
  /** The checks of one step: a picture, nothing past the window's edge, and no problem so far. */
  step(page: Page, name: string): Promise<void>;
}

export const test = base.extend<{
  guest: Guest;
  newVenue(options?: VenueOptions): Promise<Venue>;
}>({
  newVenue: async ({ request, baseURL }, use) => {
    await use((options = {}) => createVenue(request, baseURL!, options));
  },
  guest: async ({ context, browserName, hasTouch }, use, testInfo) => {
    // A desktop or Android Chrome lets a tap write the clipboard. Headless Chromium refuses without this.
    if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const problems: string[] = [];
    context.on("weberror", (error) => problems.push(`page error: ${error.error().message}`));
    context.on("console", (message) => {
      if (message.type() === "error") problems.push(`console: ${message.text()}`);
    });
    await context.exposeFunction("ocReport", (text: string) => problems.push(text));
    await context.addInitScript(watchInPage);
    let shots = 0;
    await use({
      problems,
      press: (target) => (hasTouch ? target.tap() : target.click()),
      step: async (page, name) => {
        const file = `${String(++shots).padStart(2, "0")}-${name.replaceAll(" ", "-")}.png`;
        await page.screenshot({ path: testInfo.outputPath(file), fullPage: true, animations: "disabled" });
        expect(await page.evaluate(layoutProblems, page.viewportSize()!.width), `layout at "${name}"`).toEqual([]);
        expect(problems, `errors by "${name}"`).toEqual([]);
      },
    });
    expect(problems, "page errors, console errors and CSP violations").toEqual([]);
    expect(sentMail().filter((entry) => entry.kind === "blocked"), "the test API tried to reach another machine").toEqual([]);
  },
});

export { expect };
