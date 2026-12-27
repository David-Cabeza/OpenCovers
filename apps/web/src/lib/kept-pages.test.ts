import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";

// What the page does itself in a browser that brings it back from memory after another page changed the account. That
// Chrome does not bring it back at all is walked in a real one (verify-opencovers, accounts).

/** A page of the app with modules of its own, as another tab or a page loaded later has. */
async function openPage() {
  vi.resetModules();
  const { authClient } = await import("@/lib/auth-client");
  const { dropKeptPages, signOut } = await import("@/lib/sign-out");
  authClient.$store.atoms.session!.subscribe(() => {});
  return { dropKeptPages, signOut };
}
const comeBack = () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));

let listening: MockInstance<typeof window.addEventListener>;
beforeEach(() => {
  localStorage.clear();
  listening = vi.spyOn(window, "addEventListener");
  // jsdom has no navigation: the reload only says so.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => new Response("null", { headers: { "content-type": "application/json" } }));
});
afterEach(() => {
  for (const [type, listener] of listening.mock.calls) window.removeEventListener(type, listener);
  document.documentElement.hidden = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("a page brought back with the same account shows as it was", async () => {
  await openPage();
  comeBack();
  expect(document.documentElement.hidden).toBe(false);
});

it("a page brought back after a sign-out in another one shows nothing", async () => {
  await openPage();
  const other = await openPage();
  await other.signOut();
  comeBack();
  expect(document.documentElement.hidden).toBe(true);
});

it("a page brought back after somebody signed in on another one shows nothing", async () => {
  await openPage();
  const other = await openPage();
  other.dropKeptPages();
  comeBack();
  expect(document.documentElement.hidden).toBe(true);
});

it("the page where somebody signed in shows as it was when it comes back", async () => {
  const page = await openPage();
  page.dropKeptPages();
  comeBack();
  expect(document.documentElement.hidden).toBe(false);
});
