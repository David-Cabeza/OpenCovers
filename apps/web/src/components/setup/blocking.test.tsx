import { screen, waitFor } from "@testing-library/react";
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
  blockingYears: 3,
  capabilities: { acceptsBlockingYears: true },
};

const PATH = "/v1/venues/v1/config";
const LABEL = "Years to keep erased data blocked";

function open(
  config: object = {},
  { role = "admin" as Role, demo = false, put }: { role?: Role; demo?: boolean; put?: MockResponse } = {},
) {
  const server = { config: { ...CONFIG, ...config } as Record<string, unknown> };
  const api = mockApi({
    "GET /api/demo/status": { body: { enabled: demo } },
    [`GET ${PATH}`]: () => ({ body: server.config }),
    [`PUT ${PATH}`]: put ?? ((req) => ({ body: { ...server.config, ...(req.body as object) } })),
  });
  renderWithApp(<VenueSettings venueId="v1" role={role} />);
  return { api, user: userEvent.setup() };
}

const loaded = () => waitFor(() => expect(screen.getByLabelText("Slot interval")).toHaveValue(30));
const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Save settings" }));
const sent = (api: ReturnType<typeof open>["api"]) => api.writes().map((r) => r.body as Record<string, unknown>);

async function type(user: ReturnType<typeof userEvent.setup>, years: string) {
  await loaded();
  const field = screen.getByLabelText(LABEL);
  await user.clear(field);
  if (years) await user.type(field, years);
}

describe("the blocking period", () => {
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
    expect(sent(api)[0]).not.toHaveProperty("blockingYears");
  });

  it("shows the stored period to an admin, and does not send it when unchanged", async () => {
    const { api, user } = open();
    await loaded();
    expect(screen.getByLabelText(LABEL)).toHaveValue(3);
    await save(user);
    await screen.findByText("Settings saved");
    expect(sent(api)[0]).not.toHaveProperty("blockingYears");
  });

  it("says what sealed data does when the period changes", async () => {
    open();
    await loaded();
    expect(screen.getByText(/shortening the period does not destroy it sooner/)).toBeInTheDocument();
    expect(screen.getByText(/Spain's LOPDGDD art. 32/)).toBeInTheDocument();
  });

  it("is not blamed for a lead time the server refused", async () => {
    const body = { code: "invalid_request", details: { fields: [{ path: "leadTimeMinutes", problem: "invalid" }] } };
    const { user } = open({}, { put: { status: 400, body } });
    await type(user, "4");
    await save(user);
    expect(await screen.findByText(/Lead time must be a whole number of minutes/)).toBeInTheDocument();
    expect(screen.queryByText(/Check that years to keep erased data blocked/)).not.toBeInTheDocument();
  });

  it.each(["0", "7", "2.5", ""])("refuses %j next to the field and sends nothing", async (value) => {
    const { api, user } = open();
    await type(user, value);
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a whole number from 1 to 6.");
    await save(user);
    expect(api.writes()).toHaveLength(0);
    expect(screen.getByLabelText(LABEL)).toHaveFocus();
  });

  it("saves a valid change without a question, and sends it once", async () => {
    const { api, user } = open();
    await type(user, "5");
    await save(user);
    await screen.findByText("Settings saved");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sent(api)).toEqual([expect.objectContaining({ blockingYears: 5 })]);
    expect(sent(api)[0]).not.toHaveProperty("retentionDays");
    expect(screen.getByLabelText(LABEL)).toHaveValue(5);
  });

  it("asks nothing and reads no audit log when it gets shorter", async () => {
    const { api, user } = open();
    await type(user, "1");
    await save(user);
    await screen.findByText("Settings saved");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sent(api)).toEqual([expect.objectContaining({ blockingYears: 1 })]);
    expect(api.calls("GET", "/v1/venues/v1/audit")).toHaveLength(0);
  });

  it("notes in the demo that nothing is blocked, and not elsewhere", async () => {
    open({}, { demo: true });
    await loaded();
    expect(await screen.findByText("The demo blocks no data: everything in it is made up.")).toBeInTheDocument();
    expect(screen.getByLabelText(LABEL)).toHaveValue(3);
  });

  it("has no demo note outside the demo", async () => {
    open();
    await loaded();
    expect(screen.queryByText(/The demo blocks no data/)).not.toBeInTheDocument();
  });

  it("reads in Spanish without the word correo", async () => {
    useUiStore.setState({ locale: "es" });
    open({}, { demo: true });
    expect(await screen.findByLabelText("Años que se conservan bloqueados los datos borrados")).toHaveValue(3);
    expect(screen.getByText(/La demo no bloquea datos/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/correo/i);
  });
});
