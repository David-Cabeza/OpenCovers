import type { MessageKey, Params } from "@/i18n";
import { fetchDemoStatus } from "./demo";

/**
 * What a reset came to. `replaced`: the owner now has another sandbox. `failed`: what to tell them. A failure says
 * nothing about the old sandbox: an answer that never arrived can follow a reset that worked.
 */
export type ResetOutcome = { kind: "replaced"; venueId: string } | { kind: "failed"; message: MessageKey; params?: Params };

const failed = (message: MessageKey, params?: Params): ResetOutcome => ({ kind: "failed", message, params });

/** The refusals the API makes before it replaces anything. */
const REFUSED: Record<string, MessageKey> = {
  unauthorized: "demo.reset.signedOut",
  forbidden: "demo.reset.forbidden",
  invalid_request: "demo.reset.refused",
  demo_invalid_address: "demo.reset.refused",
  demo_address_in_use: "demo.reset.refused",
  demo_full: "demo.reset.full",
  demo_busy: "demo.reset.busy",
  venue_busy: "demo.reset.venueBusy",
};

/** Refusals after which another sandbox may be there already, so the status is read again, as after any other answer. */
const LOOK_AGAIN: Record<string, MessageKey> = {
  venue_not_found: "demo.reset.gone",
  demo_reset_in_progress: "demo.reset.inProgress",
};

/** `retryAfter` is the seconds of the `Retry-After` header, 0 without one. Rounds up, so waiting that long is enough. */
function overLimit(retryAfter: number): ResetOutcome {
  if (retryAfter <= 0) return failed("demo.reset.limit");
  return retryAfter > 3600
    ? failed("demo.reset.limitHours", { count: Math.ceil(retryAfter / 3600) })
    : failed("demo.reset.limitMinutes", { count: Math.ceil(retryAfter / 60) });
}

/** How long the app waits for the answer to a reset, and then for the status. Giving up does not stop a reset. */
const ANSWER_WAIT_MS = 20_000;
const STATUS_WAIT_MS = 5_000;

/** Runs `run` with a signal that aborts after `ms`. An aborted request never delivers its answer, however late. */
async function within<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> { // i18n-ok
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ms);
  try {
    return await run(abort.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** `POST /api/demo/reset` for the sandbox `venueId`, the one `GET /api/demo/status` names. */
export async function resetDemo(venueId: string): Promise<ResetOutcome> {
  let code = "";
  try {
    const { res, body } = await within(ANSWER_WAIT_MS, async (signal) => {
      const res = await fetch("/api/demo/reset", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ venueId }),
        signal,
      });
      return { res, body: (await res.json()) as { code?: string; venueId?: string } };
    });
    if (res.ok && body.venueId) return { kind: "replaced", venueId: body.venueId };
    code = body.code ?? "";
    if (code === "demo_reset_limit") return overLimit(Number(res.headers.get("retry-after")) || 0);
    const refused = REFUSED[code];
    if (refused) return failed(refused);
  } catch {
    // No answer in time, none at all, or one that is not JSON. The reset may have happened, or may still happen.
  }
  const now = await within(STATUS_WAIT_MS, fetchDemoStatus);
  if (now.venueId && now.venueId !== venueId) return { kind: "replaced", venueId: now.venueId };
  return failed(LOOK_AGAIN[code] ?? "demo.reset.unknown");
}
