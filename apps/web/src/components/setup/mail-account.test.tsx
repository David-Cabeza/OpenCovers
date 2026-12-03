import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";
import { VenueSettings } from "./venue-settings";

const CONFIG = {
  enabled: true,
  noticeAddress: "owner@example.com",
  notificationsEnabled: true,
  resendConfigured: false,
  mailSender: "instance",
  fromEmail: "",
  slotIntervalMinutes: 30,
  leadTimeMinutes: 60,
  lastSeatingOffsetMinutes: 45,
  overbookingCeiling: 0,
  capabilities: { reportsMailSender: true },
};

const CONFIG_PATH = "/v1/venues/v1/config";

function open(config: object = {}, { demo = false, put }: { demo?: boolean; put?: MockResponse } = {}) {
  const stored = { ...CONFIG, ...config };
  const api = mockApi({
    "GET /api/demo/status": { body: { enabled: demo } },
    [`GET ${CONFIG_PATH}`]: { body: stored },
    [`PUT ${CONFIG_PATH}`]: put ?? { body: stored },
  });
  renderWithApp(<VenueSettings venueId="v1" role="admin" />);
  return api;
}

const account = async () => within(await screen.findByRole("region", { name: "Mail account in use" }));
const loaded = () => waitFor(() => expect(screen.getByLabelText("Slot interval")).toHaveValue(30));

const VENUE = /leaves from its own Resend account/;
const INSTANCE = /leaves from the Resend account of this OpenCovers installation/;
const OFF = "No mail is sent: email is switched off.";
const UNAVAILABLE = /a Resend API key or a sender address is missing/;
const NO_FROM = /From address is empty/;
const OWN_FROM = /Your From address is used with the Resend account of this installation/;
const DEMO = /sent only to the sandbox owner's own email address/;

describe("the mail account of a venue", () => {
  afterEach(() => {
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
  });

  it.each([
    ["the venue's own", { mailSender: "venue", resendConfigured: true, fromEmail: "r@example.com" }, VENUE],
    ["the installation's", {}, INSTANCE],
    ["none, switched off", { mailSender: "none", notificationsEnabled: false }, OFF],
    ["none, nothing to send with", { mailSender: "none" }, UNAVAILABLE],
  ])("says the account is %s", async (_, config, text) => {
    open(config);
    const box = await account();
    expect(box.getByText(text)).toBeInTheDocument();
    expect(box.queryByText(NO_FROM)).not.toBeInTheDocument();
    expect(box.queryByText(OWN_FROM)).not.toBeInTheDocument();
    expect(box.queryByText(DEMO)).not.toBeInTheDocument();
  });

  it.each([
    ["a venue key with no sender address", { mailSender: "venue", resendConfigured: true }, NO_FROM],
    ["the installation's account with the venue's address", { fromEmail: "r@example.com" }, OWN_FROM],
  ])("warns of %s", async (_, config, text) => {
    open(config);
    expect((await account()).getByText(text)).toBeInTheDocument();
  });

  it("in a demo sandbox says who gets mail, and does not speak of the stored address", async () => {
    open({ resendConfigured: true, fromEmail: "r@example.com" }, { demo: true });
    const box = await account();
    expect(box.getByText(DEMO)).toBeInTheDocument();
    expect(box.queryByText(OWN_FROM)).not.toBeInTheDocument();
    expect(screen.getByText(/A key saved here is not used in this demo/)).toBeInTheDocument();
  });

  it.each([
    ["no capability", { capabilities: {} }],
    ["no capabilities at all", { capabilities: undefined, mailSender: undefined }],
  ])("shows nothing about the account with %s", async (_, config) => {
    open(config);
    await loaded();
    expect(await screen.findByText(/With no key saved here/)).toBeInTheDocument();
    expect(screen.queryByText("Mail account in use")).not.toBeInTheDocument();
  });

  it("reads the saved settings, not the fields being typed", async () => {
    const user = userEvent.setup();
    open();
    const box = await account();
    await loaded();

    await user.type(screen.getByLabelText("From address"), "r@example.com");
    await user.type(screen.getByLabelText("Resend API key"), "re_typed");
    await user.click(screen.getByRole("switch", { name: "Email confirmations" }));

    expect(box.getByText(INSTANCE)).toBeInTheDocument();
    expect(box.queryByText(OWN_FROM)).not.toBeInTheDocument();
  });

  it("follows the answer to a save", async () => {
    const user = userEvent.setup();
    open({}, { put: { body: { ...CONFIG, mailSender: "venue", resendConfigured: true } } });
    const box = await account();
    await loaded();

    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await box.findByText(VENUE)).toBeInTheDocument();
    expect(box.getByText(NO_FROM)).toBeInTheDocument();
  });

  const WITH_KEY = { mailSender: "venue", resendConfigured: true, fromEmail: "r@example.com" };

  it("removes the stored key after asking, sends nothing else, and keeps what is typed", async () => {
    const user = userEvent.setup();
    const api = open(WITH_KEY, { put: { body: { ...CONFIG, fromEmail: "r@example.com", warnings: [] } } });
    const box = await account();
    await loaded();
    await user.clear(screen.getByLabelText("Lead time"));
    await user.type(screen.getByLabelText("Lead time"), "90");

    await user.click(screen.getByRole("button", { name: "Remove saved key" }));
    expect(api.writes()).toHaveLength(0);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove key" }));

    expect(await box.findByText(INSTANCE)).toBeInTheDocument();
    expect(api.writes().map((r) => r.body)).toEqual([{ resendApiKey: "" }]);
    expect(screen.queryByRole("button", { name: "Remove saved key" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Lead time")).toHaveValue(90);
    await waitFor(() => expect(screen.getByLabelText("Resend API key")).toHaveFocus());
  });

  it("keeps the key when the question is answered no", async () => {
    const user = userEvent.setup();
    const api = open(WITH_KEY);
    await account();

    await user.click(screen.getByRole("button", { name: "Remove saved key" }));
    await user.click(screen.getByRole("button", { name: "Keep key" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.writes()).toHaveLength(0);
  });

  it("says so when the key could not be removed", async () => {
    const user = userEvent.setup();
    open(WITH_KEY, { put: { status: 500, body: { code: "boom" } } });
    const box = await account();

    await user.click(screen.getByRole("button", { name: "Remove saved key" }));
    await user.click(screen.getByRole("button", { name: "Remove key" }));

    expect(await screen.findByText("Could not remove the key.")).toBeInTheDocument();
    expect(box.getByText(VENUE)).toBeInTheDocument();
  });

  it("offers no removal without a stored key", async () => {
    open();
    await account();
    expect(screen.queryByRole("button", { name: "Remove saved key" })).not.toBeInTheDocument();
  });

  it("says it in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    open({ mailSender: "none" });
    expect(await screen.findByText(/falta una clave de API de Resend o una dirección de envío/)).toBeInTheDocument();
    expect(screen.queryByText(/STOP|propia cuenta de Resend/)).not.toBeInTheDocument();
  });
});
