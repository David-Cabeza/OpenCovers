// Sonner takes a toast off the screen with a timer, 200 ms after it is dismissed, and unmounting `<Toaster />` does not
// cancel it. When the last test of a file ends sooner, the timer runs once Vitest has closed the window, React finds no
// `window`, and the run fails with every test green.
const pending: ReturnType<typeof setTimeout>[] = [];

globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
  apply(target, self, args) {
    const timer = Reflect.apply(target, self, args);
    // Only the direct caller counts: what the app does when somebody presses a toast has Sonner further down the stack.
    const caller = new Error().stack?.split("\n")[2] ?? "";
    if (caller.includes("/node_modules/sonner/")) pending.push(timer);
    return timer;
  },
});

/** Cancels the timers that Sonner left. Call it once the page is unmounted: they have nothing left to change. */
export function cancelToastTimers() {
  for (const timer of pending.splice(0)) clearTimeout(timer);
}
