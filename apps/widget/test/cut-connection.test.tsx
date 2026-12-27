// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicApi, type PublicConfig } from "../src/api";
import { App } from "../src/App";
import { addDays, todayLocal } from "../src/dates";
import { translator, type Locale } from "../src/messages";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const UNSURE: Record<Locale, string> = {
  es: "No sabemos si tu reserva se ha guardado. Mira tu correo antes de volver a reservar o llama al restaurante.",
  en: "We do not know whether your booking was saved. Check your email before booking again, or call the restaurant.",
  ca: "No sabem si la teva reserva s'ha desat. Mira el teu correu abans de tornar a reservar o truca al restaurant.",
  fr: "Nous ne savons pas si votre réservation a été enregistrée. Consultez vos e-mails avant de réserver à nouveau ou appelez le restaurant.",
  de: "Wir wissen nicht, ob deine Reservierung gespeichert wurde. Sieh in deine E-Mails, bevor du noch einmal reservierst, oder ruf das Restaurant an.",
  it: "Non sappiamo se la tua prenotazione è stata salvata. Controlla la tua email prima di prenotare di nuovo oppure chiama il ristorante.",
  pt: "Não sabemos se a sua reserva foi guardada. Consulte o seu email antes de voltar a reservar ou ligue para o restaurante.",
};

/** A guest who left only a phone gets no email to look at. */
const UNSURE_PHONE: Record<Locale, string> = {
  es: "No sabemos si tu reserva se ha guardado. Llama al restaurante antes de volver a reservar.",
  en: "We do not know whether your booking was saved. Call the restaurant before booking again.",
  ca: "No sabem si la teva reserva s'ha desat. Truca al restaurant abans de tornar a reservar.",
  fr: "Nous ne savons pas si votre réservation a été enregistrée. Appelez le restaurant avant de réserver à nouveau.",
  de: "Wir wissen nicht, ob deine Reservierung gespeichert wurde. Ruf das Restaurant an, bevor du noch einmal reservierst.",
  it: "Non sappiamo se la tua prenotazione è stata salvata. Chiama il ristorante prima di prenotare di nuovo.",
  pt: "Não sabemos se a sua reserva foi guardada. Ligue para o restaurante antes de voltar a reservar.",
};

const EMAIL = "ana@example.com";
const PHONE = "600 000 000";

const config: PublicConfig = {
  venue: { name: "Casa Test", locale: "es", phone: "+34 600 000 000" },
  minPartySize: 1,
  maxPartySize: 8,
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  leadTimeMinutes: 0,
  maxAdvanceDays: 20,
  askConsent: false,
  privacyNoticeUrl: "https://casa.example/privacy",
  challenge: { nonce: "n", issuedAt: "2026-01-01T00:00:00Z", difficulty: 1, signature: "s" },
  linkResend: false,
};

/** What happens to one press of Book on its way to the engine and back. */
type Press = (key: string) => Response;

const fails: Press = () => {
  throw new TypeError("Failed to fetch");
};
/** The status line arrives and the connection drops before the body does. */
const bodyCut: Press = () =>
  new Response(new ReadableStream({ start: (stream) => stream.error(new TypeError("network error")) }), { status: 200 });
const answers =
  (status: number, body: string): Press =>
  () =>
    new Response(body, { status });

const created = {
  reservation: {
    venue: config.venue,
    date: todayLocal(),
    time: "20:00",
    partySize: 2,
    status: "booked",
    guest: { name: "Ana", contact: "a***@example.com" },
    commentary: "",
  },
  selfServiceToken: null,
};

const goOffline = () => vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

/** The widget over a network that treats each press of Book as the next entry of `presses`, up to the details step. */
async function openDetails(presses: Press[], locale: Locale = "es", contact = EMAIL) {
  const t = translator(locale);
  const keys: string[] = [];
  const api = publicApi("pk_AAAAAAAAAAAAAAAAAAAAAA", async (url, init) => {
    if (init.method === "POST") {
      const key = (init.headers as Record<string, string>)["Idempotency-Key"]!;
      keys.push(key);
      return presses.shift()!(key);
    }
    const query = new URL(url, "http://widget.test").searchParams;
    if (url.includes("/days?")) {
      const days = Array.from({ length: Number(query.get("days")) }, (_, i) => ({
        date: addDays(query.get("from")!, i),
        status: "available",
        firstTime: "20:00",
      }));
      return new Response(JSON.stringify({ from: query.get("from"), partySize: 2, days }));
    }
    if (url.includes("/availability?")) return new Response(JSON.stringify({ times: ["20:00"], reason: null }));
    return new Response(JSON.stringify({ ...config, currentNight: todayLocal() }));
  });
  // The ticket waits out the engine's minimum fill time on a clock it takes when the form opens: this one can jump.
  const real = Date.now;
  let ahead = 0;
  vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
  const user = userEvent.setup();
  render(<App api={api} t={t} locale={locale} />);
  await user.click(await screen.findByRole("radio", { name: "20:00" }));
  await user.click(screen.getByRole("button", { name: t("action.continue") }));
  await user.click(await screen.findByRole("button", { name: t("action.continue") }));
  await user.type(await screen.findByRole("textbox", { name: t("field.name") }), "Ana");
  await user.type(screen.getByRole("textbox", { name: t("field.contact") }), contact);
  ahead = 60_000;
  const alert = screen.getByRole("alert");
  const press = async () => {
    const sent = keys.length;
    await user.click(screen.getByRole("button", { name: t("action.book") }));
    await waitFor(() => {
      expect(keys.length).toBe(sent + 1);
      expect(alert.textContent).not.toBe("");
    });
    return alert.textContent;
  };
  const book = () => user.click(screen.getByRole("button", { name: t("action.book") }));
  return { t, keys, press, book, alert };
}

describe("a connection cut while the booking is sent", () => {
  it.each(Object.keys(UNSURE) as Locale[])(
    "says in %s that nobody knows whether the booking was saved, and repeats the same key",
    async (locale) => {
      const { keys, press, alert } = await openDetails([fails, fails], locale);
      expect(await press()).toBe(UNSURE[locale]);
      // The region a screen reader watches was on the page before the text went in.
      expect(screen.getByRole("alert")).toBe(alert);
      expect(await press()).toBe(UNSURE[locale]);
      expect(keys[1]).toBe(keys[0]);
    },
  );

  it.each(Object.keys(UNSURE_PHONE) as Locale[])(
    "asks a guest in %s who left only a phone to call, and promises no email",
    async (locale) => {
      const { press } = await openDetails([fails], locale, PHONE);
      expect(await press()).toBe(UNSURE_PHONE[locale]);
    },
  );

  // A server in between answers for the engine, with or without the booking behind it. Only the engine's own code
  // says what happened.
  const between = [403, 404, 408, 502, 504, 520, 524].flatMap((status) =>
    (["before", "after"] as const).flatMap((when) =>
      ([["an email", EMAIL, UNSURE.es], ["a phone", PHONE, UNSURE_PHONE.es]] as const).map(
        ([left, contact, notice]) => ({ status, when, left, contact, notice }),
      ),
    ),
  );
  it.each(between)(
    "keeps one booking over three presses: $status $when the engine saves, a guest who left $left",
    async ({ status, when, contact, notice }) => {
      /** The engine, which books once for each key it sees. */
      const booked = new Set<string>();
      const inBetween: Press = (key) => {
        if (when === "after") booked.add(key);
        return new Response("<html>Sorry</html>", { status });
      };
      const through: Press = (key) => {
        booked.add(key);
        return new Response(JSON.stringify(created));
      };
      const { t, keys, press, book } = await openDetails([inBetween, inBetween, through], "es", contact);
      expect(await press()).toBe(notice);
      expect(await press()).toBe(notice);
      await book();
      await screen.findByRole("heading", { name: t("done.title") });
      expect(booked.size).toBe(1);
      expect(new Set(keys).size).toBe(1);
    },
  );

  it.each([
    ["the body of a 200 is cut", bodyCut],
    ["a captive portal answers 200 with its own page", answers(200, "<html>Sign in to this network</html>")],
    ["a server in between answers with its own JSON", answers(403, JSON.stringify({ error: { code: "blocked" } }))],
  ])("says it and keeps the key when %s", async (_name, first) => {
    const { keys, press } = await openDetails([first, fails]);
    expect(await press()).toBe(UNSURE.es);
    expect(await press()).toBe(UNSURE.es);
    expect(keys[1]).toBe(keys[0]);
  });

  it("says the usual thing when the browser already had no network, since nothing was sent", async () => {
    goOffline();
    const { t, press } = await openDetails([fails]);
    expect(await press()).toBe(t("error.network"));
  });

  it.each([
    ["the browser is offline", () => void goOffline(), fails],
    ["the venue is busy", () => {}, answers(503, JSON.stringify({ code: "venue_busy", retryable: true }))],
    ["there were too many attempts", () => {}, answers(429, JSON.stringify({ code: "rate_limited", retryable: true }))],
    ["the API fails", () => {}, answers(500, JSON.stringify({ code: "transient", retryable: true }))],
    ["a server in between refuses", () => {}, answers(403, "Forbidden")],
  ])("goes on saying it when the next press finds that %s", async (_name, before, second) => {
    const { keys, press } = await openDetails([fails, second]);
    expect(await press()).toBe(UNSURE.es);
    before();
    expect(await press()).toBe(UNSURE.es);
    expect(keys[1]).toBe(keys[0]);
  });

  it("brings the notice to the screen each time, since the button can be a whole screen below it", async () => {
    const seen: (string | null)[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.textContent);
    };
    try {
      const { press } = await openDetails([fails, fails]);
      await press();
      await press();
      expect(seen).toEqual([UNSURE.es, UNSURE.es]);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("gives the engine's answer, and no doubt, when the engine says the venue is busy", async () => {
    const { t, press } = await openDetails([answers(503, JSON.stringify({ code: "venue_busy", retryable: true }))]);
    expect(await press()).toBe(t("error.busy"));
  });

  it("gives the engine's answer once it refuses the booking", async () => {
    const { t, press } = await openDetails([
      fails,
      answers(409, JSON.stringify({ code: "guest_booking_limit", retryable: false })),
    ]);
    expect(await press()).toBe(UNSURE.es);
    expect(await press()).toBe(t("error.contactLimit"));
  });

  it("does not speak of a booking when what failed was reading the times", async () => {
    const api = publicApi("pk_AAAAAAAAAAAAAAAAAAAAAA", async (url) => {
      if (url.includes("/availability?")) return new Response("<html>Bad gateway</html>", { status: 502 });
      if (url.includes("/days?")) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ ...config, currentNight: todayLocal() }));
    });
    render(<App api={api} t={translator("es")} locale="es" />);
    await screen.findByRole("button", { name: translator("es")("action.retry") });
    expect(screen.queryByText(UNSURE.es)).toBeNull();
  });
});
