import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { CreateKeyDialog } from "./create-key-dialog";
import { OnlineBookingCard } from "./online-booking-card";

const PATH = "/v1/venues/v1/online-booking";

const SETTINGS = {
  enabled: false,
  bookingKey: null,
  allowedOrigins: [],
  services: null,
  weekdays: null,
  minPartySize: 1,
  maxPartySize: 8,
  leadTimeMinutes: 0,
  maxAdvanceDays: null,
  selfServiceCutoffMinutes: 120,
  maxOpenBookingsPerContact: 2,
  confirmationMode: "auto",
  askConsent: false,
  locale: "es",
  privacyNoticeUrl: null as string | null,
  controllerName: null as string | null,
  controllerContact: null as string | null,
  publicZones: [],
  showServiceNames: false,
  waitlistEnabled: false,
  theme: {},
};

const PROFILE = {
  publicProfileEnabled: false,
  street: "Calle Mayor 1",
  locality: "Madrid",
  postalCode: "28013",
  region: null,
  country: "ES",
  phone: null as string | null,
  websiteUrl: null,
  bookingUrl: null,
  cuisine: null,
  priceRange: null,
  latitude: null,
  longitude: null,
};

const CONFIG = { enabled: true, dayChangeTime: "00:00", capabilities: { enforcesEnabled: true, enforcesPrivacyNotice: true } };

function setup({
  settings = {},
  config = {},
  profile = {},
  extra = {},
}: {
  settings?: Partial<typeof SETTINGS>;
  config?: object;
  profile?: Partial<typeof PROFILE>;
  extra?: Parameters<typeof mockApi>[0];
} = {}) {
  const current = { ...SETTINGS, ...settings };
  return mockApi({
    [`GET ${PATH}`]: { body: current },
    [`PUT ${PATH}`]: (r) => ({ body: { ...current, ...(r.body as object), warnings: [] } }),
    "GET /v1/venues": { body: { venues: [{ id: "v1", name: "Casa Lola", timezone: "UTC", enabled: true, role: "admin" }] } },
    "GET /v1/venues/v1/services": { body: { services: [{ name: "lunch", openStart: "13:00", openEnd: "16:00", days: [1] }] } },
    "GET /v1/venues/v1/config": { body: { ...CONFIG, ...config } },
    "GET /v1/venues/v1/public-profile": { body: { ...PROFILE, ...profile } },
    ...extra,
  });
}

const refused = { [`PUT ${PATH}`]: { status: 409, body: { code: "privacy_notice_required" } } };
const NOTICE = "https://example.com/privacy";
const toggle = () => screen.getByLabelText("Accept online bookings");
const urlField = () => screen.getByLabelText("Privacy notice address");
const save = () => screen.getByRole("button", { name: "Save online booking" });

async function open(options?: Parameters<typeof setup>[0]) {
  const user = userEvent.setup();
  const api = setup(options);
  const view = renderWithApp(<OnlineBookingCard venueId="v1" />);
  await screen.findByLabelText("Largest party");
  return { user, api, view };
}

describe("OnlineBookingCard, what it claims about being live", () => {
  afterEach(() => {
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
    window.history.replaceState(null, "", "/");
  });

  it("says Live when online booking and Accepting reservations are both on", async () => {
    await open({ settings: { enabled: true, privacyNoticeUrl: NOTICE } });
    expect(await screen.findByText("Live")).toBeInTheDocument();
  });

  it("does not say Live while Accepting reservations is off, says why and goes to the switch", async () => {
    const { user } = await open({ settings: { enabled: true, privacyNoticeUrl: NOTICE }, config: { enabled: false } });
    expect(await screen.findByText("Not live")).toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
    expect(screen.getByText(/Guests cannot book: Accepting reservations is off/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Go to Accepting reservations" }));
    expect(window.location.search).toBe("?section=venue");
  });

  it("warns before turning on that Accepting reservations is also needed", async () => {
    await open({ config: { enabled: false } });
    expect(await screen.findByText(/Turning online booking on is not enough/)).toBeInTheDocument();
    expect(screen.getByText("Off")).toBeInTheDocument();
  });

  it("does not claim Live when the venue settings cannot be read", async () => {
    await open({
      settings: { enabled: true, privacyNoticeUrl: NOTICE },
      extra: { "GET /v1/venues/v1/config": { status: 500, body: { code: "internal" } } },
    });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByText("On")).toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
  });

  it("says Live on an older instance, where the venue setting closes nothing", async () => {
    await open({ settings: { enabled: true }, config: { enabled: false, capabilities: undefined } });
    expect(await screen.findByText("Live")).toBeInTheDocument();
    expect(screen.queryByText(/Accepting reservations is off/)).not.toBeInTheDocument();
  });

  it("asks for the privacy notice as soon as the switch goes on without one", async () => {
    const { user } = await open();
    await screen.findByLabelText("Name of the data controller");
    expect(screen.queryByText(/add the address of your privacy notice/)).not.toBeInTheDocument();
    await user.click(toggle());
    expect(screen.getByText(/add the address of your privacy notice/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add the privacy notice address" }));
    expect(urlField()).toHaveFocus();
  });

  it("puts the switch back and points to the address on privacy_notice_required", async () => {
    const { user } = await open({ extra: refused });
    await user.click(toggle());
    await user.click(save());
    expect(await screen.findByText(/still off and nothing was saved/)).toBeInTheDocument();
    expect(toggle()).not.toBeChecked();
    expect(urlField()).toHaveFocus();
    expect(urlField()).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("Online booking saved")).not.toBeInTheDocument();
  });

  it("keeps the switch on and says why when the address is cleared while on", async () => {
    const { user } = await open({ settings: { enabled: true, privacyNoticeUrl: NOTICE }, extra: refused });
    await user.clear(urlField());
    await user.click(save());
    expect(await screen.findByText(/needs this address while it is on/)).toBeInTheDocument();
    expect(toggle()).toBeChecked();
    expect(urlField()).toHaveFocus();
  });

  it("prompts a venue that is on without a notice to add one", async () => {
    await open({ settings: { enabled: true } });
    expect(await screen.findByText(/on without a privacy notice address/)).toBeInTheDocument();
  });

  it("offers no controller fields and asks for no notice on an older instance", async () => {
    const { user, api } = await open({ settings: { controllerName: undefined, controllerContact: undefined }, config: { capabilities: { enforcesEnabled: true } } });
    await user.click(toggle());
    expect(screen.queryByLabelText("Name of the data controller")).not.toBeInTheDocument();
    expect(screen.queryByText(/add the address of your privacy notice/)).not.toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(api.calls("PUT", PATH)).toHaveLength(1));
    expect(api.calls("PUT", PATH)[0].body).toEqual({ enabled: true });
  });

  it("explains the name fallback and warns while guests would see no contact", async () => {
    const { user } = await open();
    expect(await screen.findByText(/guests see “Casa Lola”/)).toBeInTheDocument();
    expect(await screen.findByText(/Guests would see no way to contact you/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Contact for guests"), "hola@example.com");
    expect(screen.queryByText(/Guests would see no way to contact you/)).not.toBeInTheDocument();
  });

  it.each([
    [{ publicProfileEnabled: true, phone: "+34 600 000 000" }, "Calle Mayor 1, 28013 Madrid"],
    [{ publicProfileEnabled: false, phone: "+34 600 000 000" }, "+34 600 000 000"],
  ])("shows the contact guests get while the field is empty (%o)", async (profile, contact) => {
    await open({ profile });
    expect(await screen.findByText(new RegExp(`Right now that is “${contact.replace("+", "\\+")}”`))).toBeInTheDocument();
    expect(screen.queryByText(/Guests would see no way to contact you/)).not.toBeInTheDocument();
  });

  it("saves the controller fields trimmed, and clears one with null", async () => {
    const { user, api } = await open({ settings: { controllerContact: "old@example.com" } });
    await user.type(await screen.findByLabelText("Name of the data controller"), "  Lola, S.L. ");
    await user.clear(screen.getByLabelText("Contact for guests"));
    await user.click(save());
    await waitFor(() => expect(api.calls("PUT", PATH)).toHaveLength(1));
    expect(api.calls("PUT", PATH)[0].body).toEqual({ controllerName: "Lola, S.L.", controllerContact: null });
  });

  it("refuses a controller name over 200 characters without sending it", async () => {
    const { user, api } = await open();
    await user.click(await screen.findByLabelText("Name of the data controller"));
    await user.paste("a".repeat(201));
    await user.click(save());
    expect(await screen.findByText("One line of plain text, up to 200 characters.")).toBeInTheDocument();
    expect(api.calls("PUT", PATH)).toHaveLength(0);
  });

  it("speaks Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    setup({ settings: { enabled: true }, config: { enabled: false } });
    renderWithApp(<OnlineBookingCard venueId="v1" />);
    expect(await screen.findByText("No está activa")).toBeInTheDocument();
    expect(screen.getByText(/Los clientes no pueden reservar/)).toBeInTheDocument();
    expect(screen.getByText(/sin dirección de aviso de privacidad/)).toBeInTheDocument();
    expect(screen.getByLabelText("Nombre del responsable")).toBeInTheDocument();
    expect(screen.getByLabelText("Contacto para el cliente")).toBeInTheDocument();
  });
});

describe("MCP setup, what a new booking needs", () => {
  afterEach(resetApiMocks);

  async function created(enabled: boolean) {
    const user = userEvent.setup();
    mockApi({
      "POST /v1/venues/v1/keys": { status: 201, body: { keys: [] } },
      "GET /v1/venues/v1/config": { body: { ...CONFIG, enabled } },
    });
    renderWithApp(<CreateKeyDialog venueId="v1" open onOpenChange={() => {}} />);
    await user.type(screen.getByLabelText("Principal"), "claude");
    await user.click(screen.getByRole("button", { name: "Create key" }));
  }

  it("names Accepting reservations as a condition", async () => {
    await created(true);
    expect(await screen.findByText(/Claude needs a write key and Accepting reservations on/)).toBeInTheDocument();
  });

  it("says it is off when it is", async () => {
    await created(false);
    expect(await screen.findByText(/Accepting reservations is off for this venue/)).toBeInTheDocument();
  });
});
