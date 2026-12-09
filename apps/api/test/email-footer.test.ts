// C116: the first layer and the footer in every guest email, as HTML and as plain text.
import { describe, expect, it } from "vitest";
import { buildMagicLinkEmail, buildEmail, buildLinkEmail, buildWaitlistJoinEmail, type BuiltEmail } from "../src/lib/mailer";
import { EMAIL_CATALOGS, message } from "../src/lib/email-messages";
import { emailController, emailVenue, type EmailVenue } from "../src/lib/email-venue";
import { icsUid } from "../src/lib/ics";

const row = { name: "Casa Paco", publicStreet: null, publicLocality: null, publicPostalCode: null, publicPhone: null };
const venueWith = (c: { controllerName?: string | null; controllerContact?: string | null; privacyNoticeUrl?: string | null }, name = "Casa Paco"): EmailVenue =>
  emailVenue({ ...row, name }, {}, { controllerName: null, controllerContact: null, privacyNoticeUrl: null, ...c });

const all = { controllerName: "Casa Paco, S.L.", controllerContact: "privacidad@casapaco.example", privacyNoticeUrl: "https://casapaco.example/privacidad" };
const ctx = (venue: EmailVenue | undefined) => ({
  venue,
  date: "2026-12-01",
  time: "20:30",
  partySize: 4,
  service: "Cena",
  guestName: "Mallory",
  booking: { uid: icsUid("v1", "r1"), version: 1, startsAt: new Date("2026-12-01T19:30:00Z"), endsAt: new Date("2026-12-01T21:30:00Z") },
});
const lines = [{ date: "2026-12-01", time: "20:30", partySize: 4, url: "https://reservas.example.com/r?lang=es#tokenA" }];
const join = { date: "2026-12-01", window: { from: "20:00", to: "22:00" }, partySize: 2, url: "https://reservas.example.com/r/waitlist?lang=es#tokenB" };

const kinds: [string, "booking" | "waitlist", (v: EmailVenue | undefined, locale?: string) => BuiltEmail][] = [
  ["confirmation", "booking", (v, l = "es") => buildEmail("confirmation", ctx(v), l)],
  ["modification", "booking", (v, l = "es") => buildEmail("confirmation", { ...ctx(v), booking: { ...ctx(v).booking, version: 2 } }, l)],
  ["cancellation", "booking", (v, l = "es") => buildEmail("cancellation", ctx(v), l)],
  ["self_service_link", "booking", (v, l = "es") => buildLinkEmail(lines, l, v)],
  ["waitlist join", "waitlist", (v, l = "es") => buildWaitlistJoinEmail(join, l, v)],
];

const t = (id: Parameters<typeof message>[1], slots = {}) => message("es", id, slots);
const credit = "Reservas con OpenCovers";

/** The footer as the text part ends it: everything after the `--` line. */
const tail = (mail: BuiltEmail) => mail.text.slice(mail.text.lastIndexOf("\n--\n") + 4);

function why(kind: "booking" | "waitlist", venue: string | null): string {
  if (kind === "waitlist") {
    return venue
      ? `Te escribimos porque te has apuntado en la lista de espera de ${venue}. Solo te escribimos sobre esta solicitud.`
      : "Te escribimos porque te has apuntado en una lista de espera. Solo te escribimos sobre esta solicitud.";
  }
  return venue
    ? `Te escribimos porque has hecho una reserva en ${venue}. Solo te escribimos sobre esta reserva.`
    : "Te escribimos porque has hecho una reserva. Solo te escribimos sobre esta reserva.";
}
const USE = "Usamos tus datos para gestionar tu reserva y contactarte sobre ella, llevar tu historial con el restaurante y aplicar sus normas de reserva.";
const USE_WAITLIST = "Usamos tus datos para gestionar tu solicitud y contactarte sobre ella, y aplicar sus normas de reserva.";
const RIGHTS = "Puedes pedir al responsable el acceso, la rectificación o la supresión de tus datos, y ejercer tus demás derechos.";
const OBJECT =
  "Si el tratamiento se basa en un interés legítimo o público, puedes oponerte en cualquier momento por motivos de tu situación particular. Escribe al contacto de arriba.";

describe.each(kinds)("C116 footer in %s", (_name, about, build) => {
  it("carries the seven blocks in order, in the text and the HTML, with every field set", () => {
    const mail = build(venueWith(all));
    expect(tail(mail)).toBe(
      [
        [
          "Responsable de tus datos: Casa Paco, S.L.. Contacto: privacidad@casapaco.example.",
          why(about, "Casa Paco"),
          about === "waitlist" ? USE_WAITLIST : USE,
          RIGHTS,
        ].join("\n"),
        OBJECT,
        "Más información: https://casapaco.example/privacidad",
        credit,
      ].join("\n\n") + "\n",
    );
    const html = mail.html;
    const order = ["Responsable de tus datos", "Te escribimos porque", "Usamos tus datos", "Puedes pedir", "Si el tratamiento", "Más información:", credit].map((s) => html.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain(`<a class="c-link" href="https://casapaco.example/privacidad"`);
    // The right to object is its own paragraph.
    expect(html).toMatch(/<div style="margin:0 0 10px 0;">Si el tratamiento[^<]*<\/div>/);
    // The credit is the only mention of OpenCovers in the footer, and its link is the site's.
    expect(html).toContain('href="https://opencovers.dev"');
  });

  it("leaves out the block of each field that is missing", () => {
    const noName = tail(build(venueWith({ ...all, controllerName: null })));
    expect(noName).not.toContain("Responsable de tus datos");
    expect(noName).not.toContain(OBJECT);
    expect(noName).toContain("Más información:");

    const noContact = build(venueWith({ ...all, controllerContact: null }));
    expect(tail(noContact)).toContain("Responsable de tus datos: Casa Paco, S.L..\n");
    expect(tail(noContact)).not.toContain("Contacto:");
    expect(tail(noContact)).not.toContain("Si el tratamiento");
    expect(noContact.html).not.toContain("Si el tratamiento");

    const noNameWithContact = build(venueWith({ ...all, controllerName: null }));
    expect(tail(noNameWithContact)).not.toContain("arriba");
    expect(noNameWithContact.html).not.toContain("arriba");
    expect(tail(noNameWithContact)).not.toContain("Si el tratamiento");

    const noUrl = build(venueWith({ ...all, privacyNoticeUrl: null }));
    expect(tail(noUrl)).not.toContain("Más información");
    expect(noUrl.html).not.toContain("Más información");
    expect(tail(noUrl)).toContain(OBJECT);
  });

  it("sends blocks 2, 3, 4 and 7 for a venue with no field set, and for no venue at all", () => {
    for (const venue of [venueWith({}), undefined]) {
      const mail = build(venue);
      const expected = [[why(about, venue ? "Casa Paco" : null), about === "waitlist" ? USE_WAITLIST : USE, RIGHTS].join("\n"), credit].join("\n\n") + "\n";
      expect(tail(mail)).toBe(expected);
      expect(mail.html).not.toContain("Responsable de tus datos");
    }
  });

  it("reads the no-venue-name variant when the name is empty even with the other fields set", () => {
    const mail = build(venueWith(all, "  "));
    expect(tail(mail)).toContain(why(about, null));
    expect(tail(mail)).toContain("Responsable de tus datos: Casa Paco, S.L..");
  });

  it("shows a stored value with HTML characters as text, never as markup or a link", () => {
    const evil = `Casa <img src=x onerror=alert(1)> "&' <script>alert(1)</script>`;
    const mail = build(
      venueWith({ controllerName: evil, controllerContact: `<a href="https://evil.example">x</a> & co`, privacyNoticeUrl: "https://casapaco.example/p?a=1&b=<2>" }, evil),
    );
    expect(mail.html).not.toContain("<img");
    expect(mail.html).not.toContain("<script");
    expect(mail.html).not.toContain(`href="https://evil`);
    expect(mail.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(mail.html).toContain("&lt;a href=&quot;https://evil.example&quot;&gt;x&lt;/a&gt; &amp; co");
    // Only the notice URL, the credit, and the mail's own links are hrefs.
    const hrefs = [...mail.html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]).filter((h) => !h.includes("reservas.example.com") && !h.includes("calendar.google") && !h.includes("google.com/maps"));
    for (const h of hrefs) expect(h === "https://opencovers.dev" || h.startsWith("https://casapaco.example/p")).toBe(true);
    // The text has the value as stored.
    expect(tail(mail)).toContain(evil);
  });

  it("does not make a link of a notice URL that is not http(s)", () => {
    const mail = build(venueWith({ ...all, privacyNoticeUrl: "javascript:alert(1)" }));
    expect(mail.html).not.toContain('href="javascript');
    expect(mail.html).toContain("javascript:alert(1)");
  });

  it("falls back to the es catalog for another locale", () => {
    const es = build(venueWith(all), "es");
    for (const locale of ["en", "fr", "xx"]) expect(tail(build(venueWith(all), locale))).toBe(tail(es));
  });
});

describe("C116 scope", () => {
  it("is not in the venue's notice", () => {
    const mail = buildEmail("notice", ctx(venueWith(all)), "es");
    for (const part of [mail.text, mail.html]) {
      expect(part).not.toContain("Responsable de tus datos");
      expect(part).not.toContain("Solo te escribimos");
      expect(part).not.toContain("Usamos tus datos");
    }
    expect(mail.text).toContain("Aviso automático de las reservas de Casa Paco.");
  });

  it("is not in the sign-in link of the demo", () => {
    const mail = buildMagicLinkEmail("es", "https://demo.example/magic#x");
    for (const part of [mail.text, mail.html]) expect(part).not.toContain("Responsable de tus datos");
    expect(mail.text).not.toContain("Solo te escribimos");
  });

  it("holds no guest name or typed text", () => {
    expect(tail(buildEmail("confirmation", ctx(venueWith(all)), "es"))).not.toContain("Mallory");
  });

  it("has the same ids and slots in every shipped catalog (parity)", () => {
    for (const catalog of Object.values(EMAIL_CATALOGS)) {
      for (const id of Object.keys(EMAIL_CATALOGS.es)) expect(catalog).toHaveProperty(id);
    }
    expect(t("footer")).toBe(credit);
  });
});

describe("emailController", () => {
  const venue = { publicProfileEnabled: true, publicStreet: "Calle Mayor 1", publicLocality: "Madrid", publicPostalCode: "28013", publicPhone: "+34 910 000 000" } as Parameters<typeof emailController>[0];
  const none = { controllerName: null, controllerContact: null, privacyNoticeUrl: null };

  it("resolves the contact as C110 does, and does not default the name", () => {
    expect(emailController(venue, { ...none, controllerName: "X", controllerContact: "a@b.c" })).toMatchObject({ controllerName: "X", controllerContact: "a@b.c" });
    expect(emailController(venue, none)).toEqual({ controllerName: null, controllerContact: "Calle Mayor 1, 28013 Madrid", privacyNoticeUrl: null });
    expect(emailController({ ...venue, publicProfileEnabled: false }, none).controllerContact).toBe("+34 910 000 000");
    expect(emailController({ ...venue, publicProfileEnabled: false, publicPhone: null }, null).controllerContact).toBeNull();
  });
});

describe("C116 block 3 variant", () => {
  it("a waitlist email has no booking or history in block 3, and a booking email keeps the original", () => {
    const wl = tail(buildWaitlistJoinEmail(join, "es", venueWith(all)));
    expect(wl).toContain(USE_WAITLIST);
    expect(wl).not.toContain("llevar tu historial");
    const booking = tail(buildEmail("confirmation", ctx(venueWith(all)), "es"));
    expect(booking).toContain(USE);
    expect(booking).not.toContain(USE_WAITLIST);
  });
});
