import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/stores/ui-store";
import type { Role } from "@/lib/api";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";
import { VenueSettings } from "./venue-settings";

const CONFIG = {
  enabled: true,
  noticeAddress: "owner@example.com",
  notificationsEnabled: false,
  resendConfigured: false,
  fromEmail: "",
  slotIntervalMinutes: 30,
  leadTimeMinutes: 60,
  lastSeatingOffsetMinutes: 45,
  overbookingCeiling: 0,
  retentionDays: 400,
  capabilities: { acceptsRetentionDays: true },
};

const PATH = "/v1/venues/v1/config";
const LABEL = "Days to keep guest data";

function open(config: object = {}, { role = "admin" as Role, put }: { role?: Role; put?: MockResponse } = {}) {
  const server = { config: { ...CONFIG, ...config } as Record<string, unknown> };
  const api = mockApi({
    "GET /api/demo/status": { body: { enabled: false } },
    [`GET ${PATH}`]: () => ({ body: server.config }),
    [`PUT ${PATH}`]: put ?? ((req) => ({ body: { ...server.config, ...(req.body as object) } })),
  });
  renderWithApp(<VenueSettings venueId="v1" role={role} />);
  return { api, server, user: userEvent.setup() };
}

const loaded = () => waitFor(() => expect(screen.getByLabelText("Slot interval")).toHaveValue(30));

async function type(user: ReturnType<typeof userEvent.setup>, days: string, label = LABEL) {
  await loaded();
  const field = screen.getByLabelText(label);
  await user.clear(field);
  if (days) await user.type(field, days);
}

const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Save settings" }));

const sent = (api: ReturnType<typeof open>["api"]) => api.writes().map((r) => r.body as Record<string, unknown>);

describe("the guest data period", () => {
  afterEach(() => {
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
  });

  it.each([
    ["an instance without the capability", {}, { capabilities: {} }],
    ["a member who is not an admin", { role: "write" as Role }, {}],
  ])("is not offered to %s, and a save does not send it", async (_, options, config) => {
    const { api, user } = open(config, options);
    await loaded();
    expect(screen.queryByLabelText(LABEL)).not.toBeInTheDocument();
    await save(user);
    await screen.findByText("Settings saved");
    expect(sent(api)[0]).not.toHaveProperty("retentionDays");
  });

  it("is not sent when the admin did not change it", async () => {
    const { api, user } = open();
    await loaded();
    expect(screen.getByLabelText(LABEL)).toHaveValue(400);
    await save(user);
    await screen.findByText("Settings saved");
    expect(sent(api)[0]).not.toHaveProperty("retentionDays");
  });

  it("is saved without a question when it gets longer", async () => {
    const { api, user } = open();
    await type(user, "730");
    await save(user);
    await screen.findByText("Settings saved");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sent(api)).toEqual([expect.objectContaining({ retentionDays: 730 })]);
    expect(screen.getByLabelText(LABEL)).toHaveValue(730);
  });

  it("says what is deleted before it gets shorter, and saves only once confirmed", async () => {
    const { api, user } = open();
    await type(user, "90");
    await save(user);

    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Keep guest data for only 90 days?")).toBeInTheDocument();
    expect(dialog.getByText(/from 400 to 90 days/)).toBeInTheDocument();
    expect(dialog.getAllByRole("listitem")).toHaveLength(5);
    expect(dialog.getByText(/Those contacts stop being blocked/)).toBeInTheDocument();
    expect(dialog.getByText(/This cannot be undone/)).toBeInTheDocument();
    expect(dialog.getByText(/privacy notice states the same period: 90 days/)).toBeInTheDocument();
    expect(api.writes()).toHaveLength(0);

    await user.click(dialog.getByRole("button", { name: "Shorten to 90 days" }));

    await screen.findByText("Settings saved");
    expect(sent(api)).toEqual([expect.objectContaining({ retentionDays: 90 })]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText(LABEL)).toHaveValue(90);
  });

  it.each([
    ["the keep button", (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Keep 400 days" }))],
    ["Escape", (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
  ])("saves nothing when the question is closed with %s, and keeps the other typing", async (_, close) => {
    const { api, user } = open();
    await type(user, "90");
    await user.clear(screen.getByLabelText("Lead time"));
    await user.type(screen.getByLabelText("Lead time"), "75");
    await save(user);
    await screen.findByRole("dialog");

    await close(user);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api.writes()).toHaveLength(0);
    expect(screen.getByLabelText(LABEL)).toHaveValue(400);
    expect(screen.getByLabelText(LABEL)).toHaveFocus();
    expect(screen.getByLabelText("Lead time")).toHaveValue(75);
  });

  it("asks when the value is shorter than what is stored now, though not shorter than what the screen showed", async () => {
    const { api, server, user } = open();
    await type(user, "500");
    server.config = { ...server.config, retentionDays: 1095 };
    await save(user);

    expect(await screen.findByText(/from 1095 to 500 days/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep 1095 days" }));
    await waitFor(() => expect(screen.getByLabelText(LABEL)).toHaveValue(1095));
    expect(api.writes()).toHaveLength(0);
  });

  it.each(["29", "1096", "90.5", ""])("refuses %j without saving", async (days) => {
    const { api, user } = open();
    await type(user, days);
    await save(user);
    expect(await screen.findByText(/must be a whole number from 30 to 1095/)).toBeInTheDocument();
    expect(api.writes()).toHaveLength(0);
  });

  it("shows a stored value outside the range and leaves it out of a save", async () => {
    const { api, user } = open({ retentionDays: 3650 });
    await loaded();
    expect(screen.getByLabelText(LABEL)).toHaveValue(3650);
    expect(screen.getByText(/The stored period, 3650 days, is outside the range/)).toBeInTheDocument();
    await save(user);
    await screen.findByText("Settings saved");
    expect(sent(api)[0]).not.toHaveProperty("retentionDays");
  });

  it.each([
    ["en", "invalid_request", 400, /The server refused the settings\. Check that days to keep guest data/],
    ["en", "forbidden", 403, /Only a venue admin signed in to this app can change how long/],
    ["es", "invalid_request", 400, /El servidor ha rechazado los ajustes\. Comprueba que los días/],
    ["es", "forbidden", 403, /Solo un admin del local que haya iniciado sesión/],
  ] as const)("in %s explains %s on a save that changed it", async (locale, code, status, text) => {
    useUiStore.setState({ locale });
    const details = code === "invalid_request" ? { fields: [{ path: "retentionDays", problem: "invalid" }] } : undefined;
    const { user } = open({}, { put: { status, body: { code, details } } });
    const names = locale === "es"
      ? { slot: "Intervalo entre franjas", days: "Días que se conservan los datos de clientes", save: "Guardar ajustes" }
      : { slot: "Slot interval", days: LABEL, save: "Save settings" };
    await waitFor(() => expect(screen.getByLabelText(names.slot)).toHaveValue(30));
    await user.clear(screen.getByLabelText(names.days));
    await user.type(screen.getByLabelText(names.days), "730");
    await user.click(screen.getByRole("button", { name: names.save }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it.each([
    ["Lead time", "leadTimeMinutes"],
    ["Last seating offset", "lastSeatingOffsetMinutes"],
  ])("blames %s, not the period sent with it, when that is what the server refused", async (label, path) => {
    const body = { code: "invalid_request", details: { fields: [{ path, problem: "invalid" }] } };
    const { user } = open({}, { put: { status: 400, body } });
    await type(user, "730");
    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), "-5");
    await save(user);
    expect(await screen.findByText(`Nothing was saved. ${label} must be a whole number of minutes, 0 or more.`)).toBeInTheDocument();
    expect(screen.queryByText(/Check that days to keep guest data/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(label)).toHaveFocus();
  });

  it("saves nothing when the stored value cannot be read", async () => {
    const { api, server, user } = open();
    await type(user, "90");
    Object.defineProperty(server, "config", { get: () => { throw new TypeError("offline"); } });
    await save(user);
    expect(await screen.findByText("Could not save the settings.")).toBeInTheDocument();
    expect(api.writes()).toHaveLength(0);
  });
});
