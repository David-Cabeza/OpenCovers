import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/lib/api";
import { CATALOG } from "@/i18n/catalog";
import { t } from "@/i18n";
import { useUiStore } from "@/stores/ui-store";
import { authErrorMessage, errorMessage, isRefusal, isUnknownOutcome } from "./error-message";

// The documented vocabulary lives in docs/contract/errors.md as "- `code`: ..." bullets.
const errorsDoc = readFileSync(resolve(__dirname, "../../../../docs/contract/errors.md"), "utf8");
const documented = [...errorsDoc.matchAll(/^- `([a-z_]+)`:/gm)].map((m) => m[1] as string);

describe("errorMessage", () => {
  afterEach(() => useUiStore.setState({ locale: "en" }));

  it("reads the documented codes from the contract", () => {
    expect(documented.length).toBeGreaterThan(30);
  });

  it.each(documented)("has a friendly message for %s", (code) => {
    const text = errorMessage(new ApiError(code, 400), "fallback");
    expect(text).not.toBe("fallback");
    expect(text.trim().length).toBeGreaterThan(0);
    expect(text).not.toBe(code);
    expect(text).not.toContain("_");
  });

  // At 04:10 with the day changing at 05:00, the booking of 05:00 already has today's date.
  it.each([
    ["en", /today/i, /service that has not started.*30 minutes/],
    ["es", /\bhoy\b/i, /servicio que aún no ha empezado.*30 minutos/],
  ] as const)("does not ask in %s to move to today a booking whose date can be today's", (locale, asksToday, says) => {
    useUiStore.setState({ locale });
    const text = errorMessage(new ApiError("not_today", 409), "fallback");
    expect(text).not.toMatch(asksToday);
    expect(text).toMatch(says);
  });

  it("only maps codes the contract documents", () => {
    const mapped = Object.keys(CATALOG.en)
      .filter((key) => key.startsWith("errors.api."))
      .map((key) => key.slice("errors.api.".length));
    // Codes only the hosted demo answers sit outside docs/contract.
    const demoOnly = ["demo_limit_reached"];
    for (const code of mapped) if (!demoOnly.includes(code)) expect(documented).toContain(code);
  });

  it("shows a retry-later message for any 429", () => {
    expect(errorMessage(new ApiError("whatever", 429), "x")).toMatch(/try again/i);
  });

  it("falls back for unknown codes and plain errors without leaking them", () => {
    expect(errorMessage(new ApiError("db_exploded", 500), "Could not save.")).toBe("Could not save.");
    expect(errorMessage(new ApiError("__proto__", 500), "Could not save.")).toBe("Could not save.");
    expect(errorMessage(new TypeError("Failed to fetch"), "Could not save.")).toBe("Could not save.");
    expect(errorMessage("boom", "Could not save.")).toBe("Could not save.");
  });
});

describe("what a failed write says about whether it was saved", () => {
  it.each([
    [new TypeError("Failed to fetch"), "unknown"],
    [new ApiError("idempotency_in_flight", 409), "unknown"],
    [new ApiError("unknown_outcome", 503), "unknown"],
    [new ApiError("transient", 500), "unknown"],
    [new ApiError("error", 502), "unknown"],
    [new ApiError("slot_taken", 409), "refused"],
    [new ApiError("outside_hours", 400), "refused"],
    // Answered before the engine reads the key, or without writing: nothing about an earlier send of it.
    [new ApiError("unauthorized", 401), "neither"],
    [new ApiError("forbidden", 403), "neither"],
    [new ApiError("rate_limited", 429), "neither"],
    [new ApiError("venue_busy", 503), "neither"],
  ])("%s is %s", (err, expected) => {
    expect(isUnknownOutcome(err) ? "unknown" : isRefusal(err) ? "refused" : "neither").toBe(expected);
  });
});

describe("authErrorMessage", () => {
  it("maps rate limiting and invitation errors, else falls back", () => {
    expect(authErrorMessage({ status: 429 }, "f")).toMatch(/try again/i);
    expect(authErrorMessage({ code: "INVALID_INVITATION" }, "f")).toBe(t("errors.api.invalid_invitation"));
    expect(authErrorMessage({ status: 401, message: "Invalid email or password" }, "f")).toBe(
      "Invalid email or password",
    );
    expect(authErrorMessage({ status: 400 }, "f")).toBe("f");
    expect(authErrorMessage({ status: 500 }, "f")).toMatch(/not responding/i);
  });

  it("falls back to the API catalog for an API code with no auth entry", () => {
    expect(authErrorMessage({ status: 400, code: "invalid_request", message: "invalid_request" }, "f")).toBe(
      t("errors.api.invalid_request"),
    );
  });

  it("explains a demo sandbox at its limit", () => {
    expect(errorMessage(new ApiError("demo_limit_reached", 409), "f")).toMatch(/reached its limit.*to keep going/);
    expect(CATALOG.es["errors.api.demo_limit_reached" as keyof typeof CATALOG.es]).toMatch(/límite/);
  });
});

describe("a refusal by a cap of the demo sandbox", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useUiStore.setState({ locale: "en" });
  });

  /** What the staff user reads when the API answers a request with this body and 409. */
  async function read(kind: string | undefined, locale: "en" | "es" = "en") {
    const body = { code: "demo_limit_reached", message: "demo_limit_reached", kind, retryable: false };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 409 }));
    useUiStore.setState({ locale });
    return errorMessage(await api.listTables("v").catch((e: unknown) => e), "fallback");
  }

  it("says to cancel or close a reservation at the cap of active ones", async () => {
    expect(await read("reservations")).toMatch(/Cancel a reservation, or mark it/);
    expect(await read("reservations", "es")).toMatch(/Cancela una reserva, o márcala/);
  });

  it.each(["reservationRows", "waitlist", "invitations"])("offers only a reset at the %s cap", async (kind) => {
    for (const locale of ["en", "es"] as const) {
      const text = await read(kind, locale);
      expect(text).toMatch(locale === "en" ? /resetting the demo.*if you have that option/i : /reiniciar la demo.*si tienes esa opción/i);
      expect(text).not.toMatch(/Delete something|Borra algo/);
    }
  });

  it("says cancelling frees no guest, and offers a known contact or a reset", async () => {
    expect(await read("guests")).toMatch(/Cancelling reservations does not free any.*already has a reservation.*reset the demo if/);
    expect(await read("guests", "es")).toMatch(/Cancelar reservas no libera.*email.*ya tenga una reserva.*reinicia la demo si/);
  });

  it.each([undefined, "tables", "services", "floorItems", "apiKeys", "a_new_kind", "__proto__"])(
    "says to delete something for kind %s",
    async (kind) => {
      expect(await read(kind)).toBe(t("errors.api.demo_limit_reached"));
    },
  );
});
