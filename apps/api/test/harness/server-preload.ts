// Loaded with `--import` into the server the harness starts (test/harness/server.ts), before src/index.ts. It gives a
// test what it needs from inside that process: the clock, and the guards test/setup.ts holds an in-process server to.
// Nothing in src/ knows about it, and test/ is not in the production image (test/test-hooks.test.ts).
import { readFileSync } from "node:fs";
import { lockOrderProblems, watchLocks } from "../lock-observer";
import { blockResend, drainBlockedSends } from "../no-resend";

const clockFile = process.env.OPENCOVERS_TEST_CLOCK_FILE;
const RealDate = Date;

/** The instant in the clock file, frozen, or the real time while the file is empty. */
function now(): number {
  const text = readFileSync(clockFile!, "utf8");
  return text ? RealDate.parse(text) : RealDate.now();
}

// Only `Date` moves, as `vi.useFakeTimers({ toFake: ["Date"] })` does. PostgreSQL's `now()` stays real.
if (clockFile) {
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length > 0 ? args : [now()], newTarget),
    get: (target, key, receiver) => (key === "now" ? now : Reflect.get(target, key, receiver)),
  });
}

blockResend();
if (process.env.LOCK_ORDER !== "off") watchLocks();

process.on("message", (message) => {
  if (message === "drain") process.send!({ locks: lockOrderProblems(), sends: drainBlockedSends() });
});
process.channel?.unref();
