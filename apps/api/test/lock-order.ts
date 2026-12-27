// The engine's lock order, as data. test/lock-observer.ts asks the database what each transaction of the engine holds
// after every statement, and `judge` compares what a statement added with what was already held.
//
// A lock is named by its class, not by its key or row: `advisory:<prefix of the hashed text>` or `row:<table>`. A
// transaction takes classes in the order of LOCK_ORDER, skipping any it has no use for. Several locks of one class may
// be held at once; the order among them is NOT checked here.

/** `advisory:<prefix>` or `row:<table>`; the venue's counters are told apart as `row:venue_sequences/<name>`. */
export type LockClass = `advisory:${string}` | `row:${string}`;

export type LockMode = "shared" | "exclusive" | "key share" | "share" | "no key update" | "update";

export interface Lock {
  cls: LockClass;
  /** The hashed text of an advisory lock, or the primary key of a row. */
  id: string;
  mode: LockMode;
}

/**
 * One entry is one rank. An inner list holds classes that one loop takes in turn, so neither comes first.
 * A new advisory lock or a newly locked table fails the tests until it is given a place here.
 */
export const LOCK_ORDER: readonly (LockClass | readonly LockClass[])[] = [
  // The hosted demo's per-account locks, taken around everything a sandbox write does.
  "advisory:demo-sandbox",
  "row:demo_sandbox",
  // Taken at the top of a write, before anything it protects.
  "advisory:logo",
  "advisory:idempotency",
  "advisory:waitlist-contact",
  "advisory:waitlist-date",
  "advisory:link-resend",
  "advisory:guest-modify-email",
  "advisory:link-email",
  "advisory:blocklist",
  // FOR SHARE (retention) and FOR NO KEY UPDATE (config save). FOR UPDATE has its own rule below.
  "row:venues",
  // What an erasure or a staff write holds of one booking or one waitlist entry.
  "row:reservations",
  "row:waitlist",
  "row:waitlist_links",
  // Access to a venue.
  "row:venue_memberships",
  ["row:grants", "row:api_keys"],
  "row:account",
  "row:session",
  "row:oauth_access_token",
  "row:oauth_refresh_token",
  "row:oauth_consent",
  "row:oauth_client",
  "row:webhook_endpoints",
  "row:invitations",
  "row:user",
  // What a booking takes on its way to the floor (lib/reservations.ts).
  "advisory:accepting",
  "advisory:sandbox-cap",
  "advisory:guest-night",
  "advisory:online-open",
  "row:guests",
  "row:guest_audit",
  "advisory:planner",
  "advisory:overbooking",
  // Rows only their own kind of write touches.
  "row:services",
  "row:tables",
  "row:floor_items",
  "row:table_allocations",
  "row:venue_logos",
  "row:guest_blocklist",
  "row:idempotency_keys",
  "row:tombstones",
  "row:blocked_data",
  "row:events",
  // The logs come last: the audit counter after every other lock (ADR-0044), then the events.
  "row:venue_sequences/audit",
  "row:membership_audit",
  "advisory:events",
  "row:venue_sequences/events",
  // Held from the last check of a sandbox build to its commit, so that counting sandboxes is exact.
  "advisory:demo-admission",
];

/**
 * Rows that are only ever locked under a lock on their parent row, so they have no place in the order. The check is
 * that a row of the parent's class is held by more than a foreign-key check, not that it is this row's parent.
 */
export const GUARDED: Partial<Record<LockClass, LockClass>> = {
  // Every writer of links takes the reservation's row first (lib/self-service.ts).
  "row:self_service_links": "row:reservations",
  // Erasure deletes a booking's waiting mails under its row (lib/venue.ts). Retention takes them with SKIP LOCKED.
  "row:email_outbox": "row:reservations",
  // Written only under the venue row FOR UPDATE (lib/online-booking.ts).
  "row:venue_online_booking": "row:venues",
};

/**
 * Tables that other rows reference. A foreign-key check takes FOR KEY SHARE on the parent row, which waits only for a
 * FOR UPDATE (or a delete) of it. Each entry lists what a holder of that FOR UPDATE may still take, besides rows of the
 * parent itself and GUARDED ones. A check of the parent has no place in the order, except that it comes before all of
 * those: the two rules together are why it can be left out.
 */
export const PARENTS: Partial<Record<LockClass, readonly LockClass[]>> = {
  // Nearly every write references its venue, so whoever holds one FOR UPDATE takes nothing more.
  "row:venues": [],
  // Handing over the owner mark holds the accounts and writes the audit log (lib/signup.ts).
  "row:user": ["row:venue_sequences/audit", "row:membership_audit"],
};

/**
 * Problems that are known and accepted, each with the reason. A problem is dropped when its rule and both lock classes
 * match and one frame of its stack matches `frame`. Add one only with a reason that says why no deadlock can close.
 */
export interface Accepted {
  rule: Problem["rule"];
  acquired: LockClass;
  held: LockClass;
  frame: RegExp;
  reason: string;
}

export const ACCEPTED: readonly Accepted[] = [
  {
    rule: "after parent for update",
    acquired: "row:user",
    held: "row:venues",
    frame: /demo\/reset\.ts/,
    reason:
      "A demo reset purges the sandbox's venue and builds a new one in one transaction. The venue row it holds is the deleted old one, which every other writer has stopped at (purge.ts lockSandbox), and the build touches only the new venue.",
  },
  {
    rule: "after parent for update",
    acquired: "advisory:demo-admission",
    held: "row:venues",
    frame: /demo\/reset\.ts/,
    reason: "Same reset: the venue row held is the old sandbox's, already deleted by this transaction.",
  },
  {
    rule: "after parent for update",
    acquired: "row:events",
    held: "row:venues",
    frame: /purgeVenue|cleanupExpiredSandboxes|demo\/reset\.ts/,
    reason:
      "A sandbox purge locks the venue row and then every row it deletes, the rows with NOWAIT, and gives everything back and retries if one is held (demo/purge.ts lockSandbox). test/demo-purge-lock-order.test.ts covers it.",
  },
  {
    rule: "after parent for update",
    acquired: "row:user",
    held: "row:venues",
    frame: /deleteAccount|cleanupExpiredSandboxes|deleteSandboxlessAccount/,
    reason:
      "An expired sandbox's account goes after its venue row is deleted. Nothing but the sandbox's own owner could reference it, and that account has been idle for the whole retention period.",
  },
  {
    rule: "after parent for update",
    acquired: "row:session",
    held: "row:venues",
    frame: /deleteAccount|cleanupExpiredSandboxes|deleteSandboxlessAccount/,
    reason: "The cascade of the same account deletion: its sessions have been idle for the retention period.",
  },
  {
    rule: "out of order",
    acquired: "row:reservations",
    held: "row:guests",
    frame: /backfillGuests/,
    reason:
      "Guest backfill (lib/guests.ts) takes a guest and then reservations; erasure by contact takes reservations first. Known and not fixed: it runs only from `db:migrate`, on a database that is being written. test/lock-order-known.test.ts reproduces it.",
  },
];

/** Test files the observer does not watch (test/setup.ts), with the reason. The reason must be about cost, not about a result. */
export const UNWATCHED: Readonly<Record<string, string>> = {
  "bind-limit.test.ts":
    "Merges and erases guests holding 70,000 reservations. Every locking statement costs the observer a query, and the file runs minutes longer and past its timeouts with the check on. Its paths are the ones erasure-lock-order, merge-chain-lock-order and the guests tests watch with small sets.",
};

export interface Problem {
  rule: "unknown lock" | "out of order" | "after parent for update" | "unguarded" | "upgrade";
  acquired: Lock;
  held?: Lock;
}

const RANK = new Map<LockClass, number>(
  LOCK_ORDER.flatMap((entry, rank) => (typeof entry === "string" ? [entry] : entry).map((name) => [name, rank] as const)),
);

const STRENGTH: Record<LockMode, number> = { "key share": 0, share: 1, "no key update": 2, update: 3, shared: 0, exclusive: 1 };

export function nameOf(lock: Lock): LockClass {
  if (lock.cls === "row:venue_sequences") return `${lock.cls}/${lock.id.slice(lock.id.lastIndexOf("/") + 1)}`;
  return lock.cls;
}

/** The foreign-key check on a parent row: no place in the order, as held or as acquired. */
const isReferenceCheck = (lock: Lock) => lock.mode === "key share" && PARENTS[lock.cls] !== undefined;

/**
 * What one statement did wrong: `held` is what its transaction held before it, `acquired` what it added or
 * strengthened. `noWait` marks a statement that takes a lock or goes without, which can never close a cycle.
 */
export function judge(held: readonly Lock[], acquired: readonly Lock[], noWait: boolean): Problem[] {
  const problems: Problem[] = [];
  const exclusive = held.filter((h) => h.mode === "update" && PARENTS[h.cls] !== undefined);
  for (const lock of acquired) {
    const name = nameOf(lock);
    const rank = RANK.get(name);
    const guard = GUARDED[name];
    if (rank === undefined && guard === undefined) {
      problems.push({ rule: "unknown lock", acquired: lock });
      continue;
    }
    if (noWait) continue;
    const before = held.find((h) => h.cls === lock.cls && h.id === lock.id);
    if (before) {
      // Another transaction can hold the weaker mode too, and each then waits for the other to let go.
      if (STRENGTH[lock.mode] > STRENGTH[before.mode]) problems.push({ rule: "upgrade", acquired: lock, held: before });
      continue;
    }
    if (guard !== undefined) {
      if (!held.some((h) => nameOf(h) === guard && h.mode !== "key share")) problems.push({ rule: "unguarded", acquired: lock });
      continue;
    }
    // Whoever holds such a parent FOR UPDATE waits for nothing, so the check can wait there and close no cycle.
    const harmless = isReferenceCheck(lock) && PARENTS[lock.cls]!.length === 0;
    const parent = harmless ? undefined : exclusive.find((h) => h.cls !== lock.cls && !PARENTS[h.cls]!.includes(name));
    if (parent) {
      problems.push({ rule: "after parent for update", acquired: lock, held: parent });
      continue;
    }
    const later = held.find((h) => {
      const other = nameOf(h);
      if (isReferenceCheck(lock)) return PARENTS[lock.cls]!.includes(other);
      return !isReferenceCheck(h) && GUARDED[other] === undefined && (RANK.get(other) ?? -1) > rank!;
    });
    if (later) problems.push({ rule: "out of order", acquired: lock, held: later });
  }
  return problems;
}
