// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App";
import type { PublicApi, PublicConfig, PublicDay } from "../src/api";
import { addDays, todayLocal } from "../src/dates";
import { CATALOGS, translator } from "../src/messages";

afterEach(cleanup);

const base: PublicConfig = {
  venue: { name: "Casa Test", locale: "en", phone: null },
  minPartySize: 1,
  maxPartySize: 8,
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  leadTimeMinutes: 0,
  maxAdvanceDays: 20,
  askConsent: false,
  privacyNoticeUrl: "https://casa.example/privacy",
  controller: { name: "Casa Test Hospitality SL", contact: "datos@casa.example" },
  waitlistEnabled: true,
  challenge: { nonce: "n", issuedAt: "2026-01-01T00:00:00Z", difficulty: 1, signature: "s" },
  linkResend: false,
};

type Form = "booking" | "waitlist";

/** Walks the widget to the step that sends the guest's details, for the booking or for the waitlist. */
async function open(form: Form, over: Partial<PublicConfig> = {}, locale = "en") {
  const t = translator(locale as keyof typeof CATALOGS);
  const config = { ...base, ...over };
  const api = {
    config: async () => ({ ok: true as const, value: config }),
    days: async (from: string, n: number, party: number) => {
      const status = form === "booking" ? ("available" as const) : ("full" as const);
      const days: PublicDay[] = Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), status, firstTime: null }));
      return { ok: true as const, value: { from, partySize: party, days } };
    },
    availability: async () => ({ ok: true as const, value: { times: form === "booking" ? ["20:30"] : [], reason: null } }),
  } as unknown as PublicApi;
  render(<App api={api} t={t} locale={locale} />);
  const user = userEvent.setup();
  if (form === "booking") {
    await user.click(await screen.findByRole("radio", { name: "20:30" }));
    await user.click(screen.getByRole("button", { name: t("action.continue") }));
    await user.click(await screen.findByRole("button", { name: t("action.continue") }));
    await screen.findByRole("heading", { name: t("step.details") });
  } else {
    // With every day full the widget starts on today and offers the waitlist.
    await user.click(await screen.findByRole("button", { name: t("waitlist.join") }));
    await screen.findByRole("heading", { name: t("step.waitlist") });
  }
  return { t, layer: screen.getByRole("region", { name: t("privacy.title") }) };
}

const terms = (layer: HTMLElement) => within(layer).getAllByRole("term").map((term) => term.textContent);
const precedes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const send = { booking: "action.book", waitlist: "waitlist.submit" } as const;
const purpose = { booking: "privacy.purposeBooking", waitlist: "privacy.purposeWaitlist" } as const;

describe.each(["booking", "waitlist"] as const)("the first layer on the %s form", (form) => {
  it("names the controller, how to reach them, the purpose, the rights and the notice, before the send button", async () => {
    for (const locale of ["es", "en"]) {
      const { t, layer } = await open(form, {}, locale);
      expect(terms(layer)).toEqual(
        (["privacy.controller", "privacy.contact", "privacy.purpose", "privacy.rights", "privacy.more"] as const).map((id) => t(id)),
      );
      expect(within(layer).getByText("Casa Test Hospitality SL")).toBeTruthy();
      expect(within(layer).getByText("datos@casa.example")).toBeTruthy();
      expect(within(layer).getByText(t(purpose[form]))).toBeTruthy();
      expect(within(layer).getByText(t("privacy.rightsBody"))).toBeTruthy();
      const link = within(layer).getByRole("link", { name: t("notice.privacy") });
      expect(link.getAttribute("href")).toBe("https://casa.example/privacy");
      expect(screen.getAllByRole("link", { name: t("notice.privacy") })).toHaveLength(1);
      expect(precedes(layer, screen.getByRole("button", { name: t(send[form]) }))).toBe(true);
      cleanup();
    }
  });

  it("states the right to object in a box of its own, after the layer and before the send button, in every locale", async () => {
    for (const locale of Object.keys(CATALOGS)) {
      // The least an engine can send: the box does not depend on a controller or a notice.
      const { t, layer } = await open(form, { controller: undefined, privacyNoticeUrl: null }, locale);
      const box = screen.getByRole("region", { name: t("privacy.objectionTitle") });
      expect(within(box).getByText(t("privacy.objectionBody"))).toBeTruthy();
      expect(layer.contains(box)).toBe(false);
      expect(precedes(layer, box)).toBe(true);
      expect(precedes(box, screen.getByRole("button", { name: t(send[form]) }))).toBe(true);
      cleanup();
    }
  });

  it("leaves out a contact and a notice the venue does not have", async () => {
    const { t, layer } = await open(form, { controller: { name: "Casa Test", contact: null }, privacyNoticeUrl: null });
    expect(terms(layer)).toEqual((["privacy.controller", "privacy.purpose", "privacy.rights"] as const).map((id) => t(id)));
    expect(within(layer).queryByRole("link")).toBeNull();
  });

  it("names no controller when an older API sends none, and still states the purpose and the rights", async () => {
    const { t, layer } = await open(form, { controller: undefined });
    expect(terms(layer)).toEqual((["privacy.purpose", "privacy.rights", "privacy.more"] as const).map((id) => t(id)));
  });

  it("shows what the venue wrote as text, never as markup", async () => {
    const controller = { name: '<img src=x onerror="alert(1)">', contact: '<a href="https://evil.example">click</a>' };
    const { layer } = await open(form, { controller });
    expect(within(layer).getByText(controller.name)).toBeTruthy();
    expect(within(layer).getByText(controller.contact)).toBeTruthy();
    expect(layer.querySelector("img")).toBeNull();
    expect(within(layer).getAllByRole("link")).toHaveLength(1);
  });
});

describe("the waitlist information beside the first layer", () => {
  it("comes after the objection box and before the send button, with no box to tick", async () => {
    const { t } = await open("waitlist");
    const notice = screen.getByText(t("waitlist.notice", { venue: "Casa Test" }));
    expect(precedes(screen.getByRole("region", { name: t("privacy.objectionTitle") }), notice)).toBe(true);
    expect(precedes(notice, screen.getByRole("button", { name: t("waitlist.submit") }))).toBe(true);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
