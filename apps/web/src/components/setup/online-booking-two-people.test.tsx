// Settings > Online with two people in it. The mock keeps what is stored, as the API does, and the other person writes to it directly.
import { useState } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { Service } from "@/lib/api";
import type { OnlineBooking } from "@/lib/online-booking";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { SetupView } from "./setup-view";

const PATH = "/v1/venues/v1/online-booking";
const service = (name: string): Service => ({ name, openStart: "20:00", openEnd: "23:00", days: [1, 2, 3, 4, 5, 6, 7] });

const STORED: OnlineBooking = {
  enabled: true,
  bookingKey: "pk_1",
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
  privacyNoticeUrl: "https://casa.example/privacy",
  publicZones: [],
  showServiceNames: false,
  waitlistEnabled: false,
  theme: {},
};

async function open(names: string[], services: string[] | null, more: Partial<OnlineBooking> = {}) {
  const server = { names, stored: { ...STORED, ...more, services }, loseNextAnswer: false, whileSaving: () => {} };
  const api = mockApi({
    "GET /v1/venues/v1/services": () => ({ body: { services: server.names.map(service) } }),
    "GET /v1/venues/v1/tables": () => ({ body: { tables: [] } }),
    [`GET ${PATH}`]: () => ({ body: server.stored }),
    [`PUT ${PATH}`]: (req) => {
      const { theme, ...update } = req.body as Partial<OnlineBooking>;
      if (update.services?.some((n) => !server.names.includes(n))) return { status: 400, body: { code: "invalid_request" } };
      server.stored = { ...server.stored, ...update, ...(theme !== undefined && { theme: theme ?? {} }) };
      server.whileSaving();
      if (server.loseNextAnswer) {
        server.loseNextAnswer = false;
        throw new TypeError("Failed to fetch");
      }
      return { body: { ...server.stored, warnings: [] } };
    },
  });
  window.history.replaceState(null, "", "/?section=online");
  const user = userEvent.setup();
  // The time the app keeps what it read, so a screen left open is as old here as there.
  renderWithApp(<SetupView venueId="v1" role="admin" />, { staleTime: 30_000 });
  await screen.findByLabelText("Largest party");
  if (names.length > 0) await screen.findByLabelText(names[0]);

  const button = (name: string) => screen.getByRole("button", { name });
  const lead = () => screen.getByLabelText("Lead time (minutes)");
  return {
    server,
    user,
    lead,
    puts: () => api.calls("PUT", PATH).map((r) => r.body as Partial<OnlineBooking>),
    /** What the guest page offers: the API opens every service for null, and no hour for a deleted name. */
    bookable: () => server.names.filter((n) => server.stored.services?.includes(n) ?? true),
    async type(field: HTMLElement, text: string) {
      await user.clear(field);
      await user.type(field, text);
    },
    /** Saves and waits until the answer has been taken in, whatever it was. */
    async save() {
      await user.click(button("Save online booking"));
      await waitFor(() => expect(button("Save online booking")).toBeEnabled());
    },
    async touchBin(name: string, answer: "Keep service" | "Go to online booking") {
      await user.click(screen.getByRole("tab", { name: "Dining room" }));
      await user.click(await screen.findByRole("button", { name: `Remove ${name}` }));
      const reply = await within(await screen.findByRole("dialog")).findByRole("button", { name: answer });
      await waitFor(() => expect(reply).toBeEnabled());
      await user.click(reply);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      if (answer === "Keep service") await user.click(screen.getByRole("tab", { name: "Online" }));
    },
  };
}

describe("Online booking settings with two people in Settings", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    resetApiMocks();
  });

  it.each(["Keep service", "Go to online booking"] as const)(
    "keeps closed a service somebody else added and closed, after the bin of another one and '%s'",
    async (answer) => {
      const { server, lead, type, save, touchBin, bookable, puts } = await open(["cena", "comida"], null);
      server.names = ["cena", "comida", "privado"];
      server.stored = { ...server.stored, services: ["cena", "comida"] };

      await touchBin("comida", answer);
      await type(lead(), "15");
      await save();

      expect(server.stored).toMatchObject({ leadTimeMinutes: 15, services: ["cena", "comida"] });
      expect(bookable()).toEqual(["cena", "comida"]);
      expect(puts()).toEqual([{ leadTimeMinutes: 15 }]);
    },
  );

  it("keeps it closed after two saves in a row", async () => {
    const { server, lead, type, save, puts } = await open(["cena", "comida"], null);
    server.names = ["cena", "comida", "privado"];
    server.stored = { ...server.stored, services: ["cena", "comida"] };

    await type(lead(), "15");
    await save();
    await type(lead(), "20");
    await save();

    expect(server.stored).toMatchObject({ leadTimeMinutes: 20, services: ["cena", "comida"] });
    expect(puts()).toEqual([{ leadTimeMinutes: 15 }, { leadTimeMinutes: 20 }]);
  });

  it("does not read 'every service' into a list that this screen did not know was longer", async () => {
    const { server, user, save } = await open(["cena", "comida"], ["cena"]);
    server.names = ["cena", "comida", "privado"];

    await user.click(screen.getByLabelText("comida"));
    await save();

    expect(server.stored.services).toEqual(["cena", "comida"]);
    expect(screen.getByLabelText("privado")).not.toBeChecked();
  });

  it("does not read it into a list that somebody else completed", async () => {
    const { server, user, save } = await open(["cena", "comida", "brunch"], ["cena"]);
    server.stored = { ...server.stored, services: ["cena", "brunch"] };

    await user.click(screen.getByLabelText("comida"));
    await save();

    expect(server.stored.services).toEqual(["cena", "brunch", "comida"]);
  });

  it("saves every service when the person ticks the last one, and they see it so", async () => {
    const { server, user, save } = await open(["cena", "comida"], ["cena"]);

    await user.click(screen.getByLabelText("comida"));
    await save();

    expect(server.stored.services).toBeNull();
  });

  it("keeps the service somebody else added and chose, and the one this person chooses", async () => {
    const { server, user, lead, type, save } = await open(["cena", "comida", "privado"], ["cena"]);
    server.names = ["cena", "comida", "privado", "brunch"];
    server.stored = { ...server.stored, services: ["cena", "brunch"] };

    await type(lead(), "15");
    await save();
    expect(server.stored.services).toEqual(["cena", "brunch"]);
    await user.click(screen.getByLabelText("comida"));
    await save();

    expect(server.stored.services).toEqual(["cena", "brunch", "comida"]);
    expect(screen.getByLabelText("brunch")).toBeChecked();
  });

  it("does not bring back a service somebody else took off the list", async () => {
    const { server, user, save } = await open(["cena", "comida", "brunch"], ["cena", "comida"]);
    server.stored = { ...server.stored, services: ["cena"] };

    await user.click(screen.getByLabelText("brunch"));
    await save();

    expect(server.stored.services).toEqual(["cena", "brunch"]);
    expect(screen.getByLabelText("comida")).not.toBeChecked();
  });

  it("keeps a service open that was added while every one was, when this person closes another", async () => {
    const { server, user, save } = await open(["cena", "comida"], null);
    server.names = ["cena", "comida", "brunch"];

    await user.click(screen.getByLabelText("comida"));
    await save();

    expect(server.stored.services).toEqual(["cena", "brunch"]);
  });

  it("lets the last save win over the same service, and shows what was left", async () => {
    const { server, user, save } = await open(["cena", "comida", "brunch"], ["cena"]);
    await user.click(screen.getByLabelText("comida"));
    // The other person ticks it too, saves, thinks again, and takes it off.
    server.stored = { ...server.stored, services: ["cena", "comida"] };
    server.stored = { ...server.stored, services: ["cena"] };
    await save();
    expect(server.stored.services).toEqual(["cena", "comida"]);
    expect(screen.getByLabelText("comida")).toBeChecked();

    // Now the other one saves last, and this screen shows it after its next save.
    server.stored = { ...server.stored, services: ["cena"] };
    await user.click(screen.getByLabelText("Show service names"));
    await save();
    expect(server.stored).toMatchObject({ services: ["cena"], showServiceNames: true });
    expect(screen.getByLabelText("comida")).not.toBeChecked();
  });

  it("saves the rest when a service this person ticked has been deleted", async () => {
    const { server, user, lead, type, save, bookable, puts } = await open(["cena", "comida", "brunch"], ["comida"]);
    await user.click(screen.getByLabelText("cena"));
    await type(lead(), "15");
    server.names = ["comida", "brunch"];

    await save();

    expect(await screen.findByText("Online booking saved")).toBeInTheDocument();
    expect(puts()).toEqual([{ leadTimeMinutes: 15 }]);
    expect(server.stored).toMatchObject({ leadTimeMinutes: 15, services: ["comida"] });
    expect(bookable()).toEqual(["comida"]);
    expect(screen.queryByLabelText("cena")).not.toBeInTheDocument();
  });

  it("stays on every service when somebody else adds one", async () => {
    const { server, lead, type, save, bookable } = await open(["cena", "comida"], null);
    server.names = ["cena", "comida", "brunch"];

    await type(lead(), "15");
    await save();

    expect(server.stored).toMatchObject({ leadTimeMinutes: 15, services: null });
    expect(bookable()).toEqual(["cena", "comida", "brunch"]);
  });

  it.each([
    ["names a deleted service and all that are left", ["cena", "comida"], ["cena", "comida", "vieja"]],
    ["names the only service there is", ["cena"], ["cena"]],
  ])("leaves a list that %s as it is when another setting is saved", async (_, names, services) => {
    const { server, lead, type, save } = await open(names, services);

    await type(lead(), "15");
    await save();

    expect(server.stored).toMatchObject({ leadTimeMinutes: 15, services });
  });

  it.each([
    ["one more service", ["cena", "comida", "brunch"], ["cena"], "comida", ["cena", "comida"]],
    ["the last service", ["cena", "comida"], ["cena"], "comida", null],
    ["one service less", ["cena", "comida"], null, "comida", ["cena"]],
  ])("ends the same when the answer to saving %s is lost and it is saved again", async (_, names, services, tap, left) => {
    const { server, user, lead, type, save } = await open(names, services);
    await user.click(screen.getByLabelText(tap));
    await type(lead(), "15");
    server.loseNextAnswer = true;

    await save();
    expect(server.stored).toMatchObject({ leadTimeMinutes: 15, services: left });
    await save();

    expect(server.stored).toMatchObject({ leadTimeMinutes: 15, services: left });
    expect(lead()).toHaveValue("15");
  });

  it("keeps what was typed and ticked after the bin of a service, and does not write over somebody else's setting", async () => {
    const { server, user, lead, type, save, touchBin } = await open(["cena", "comida", "brunch"], ["cena", "comida"]);
    await type(lead(), "90");
    await user.click(screen.getByLabelText("brunch"));
    server.stored = { ...server.stored, maxPartySize: 6, services: ["cena"] };

    await touchBin("comida", "Keep service");
    expect(lead()).toHaveValue("90");
    expect(screen.getByLabelText("brunch")).toBeChecked();
    expect(screen.getByLabelText("Largest party")).toHaveValue("6");
    await save();

    expect(server.stored).toMatchObject({ leadTimeMinutes: 90, maxPartySize: 6, services: ["cena", "brunch"] });
  });

  it("keeps what is typed while the answer to a save is on its way", async () => {
    const { server, lead, type, save } = await open(["cena", "comida"], null);
    await type(lead(), "15");
    server.whileSaving = () => fireEvent.change(screen.getByLabelText("Largest party"), { target: { value: "5" } });
    await save();
    expect(server.stored).toMatchObject({ leadTimeMinutes: 15, maxPartySize: 8 });
    expect(screen.getByLabelText("Largest party")).toHaveValue("5");

    await save();
    expect(server.stored).toMatchObject({ leadTimeMinutes: 15, maxPartySize: 5 });
  });

  it("does not write over the days, zones or colors somebody else changed", async () => {
    const { server, user, save, touchBin } = await open(["cena", "comida"], null, { publicZones: ["Bar", "Sala"] });
    await user.click(screen.getByLabelText("Mon"));
    await user.click(screen.getByLabelText(/^Bar/));
    await user.selectOptions(screen.getByLabelText("Font"), "serif");
    server.stored = {
      ...server.stored,
      weekdays: [1, 2, 3, 4, 5, 6],
      publicZones: ["Bar", "Sala", "Patio"],
      theme: { colors: { primary: "#112233" } },
    };

    await touchBin("comida", "Keep service");
    await save();

    expect(server.stored).toMatchObject({
      weekdays: [2, 3, 4, 5, 6],
      publicZones: ["Sala", "Patio"],
      theme: { colors: { primary: "#112233" }, font: "serif" },
    });
  });

  it("saves nothing for what was put back as it was", async () => {
    const { server, user, lead, type, save, puts } = await open(["cena", "comida"], null);
    await user.click(screen.getByLabelText("comida"));
    await user.click(screen.getByLabelText("comida"));
    await type(lead(), "5");
    await type(lead(), "0");
    server.stored = { ...server.stored, services: ["cena"], leadTimeMinutes: 30 };

    await save();

    expect(await screen.findByText("Nothing to save")).toBeInTheDocument();
    expect(puts()).toEqual([]);
    expect(lead()).toHaveValue("30");
    expect(screen.getByLabelText("comida")).not.toBeChecked();
  });

  it("asks for one service when the last one that is left is taken off", async () => {
    const { server, user, save, puts } = await open(["cena", "comida"], null);
    server.stored = { ...server.stored, services: ["cena"] };

    await user.click(screen.getByLabelText("cena"));
    await save();

    expect(await screen.findByText("Pick at least one service.")).toBeInTheDocument();
    expect(puts()).toEqual([]);
  });

  it("does not take unsaved changes to another restaurant", async () => {
    const api = mockApi({
      "GET /v1/venues/v1/services": { body: { services: [service("cena")] } },
      "GET /v1/venues/v2/services": { body: { services: [service("cena")] } },
      [`GET ${PATH}`]: { body: STORED },
      "GET /v1/venues/v2/online-booking": { body: STORED },
    });
    window.history.replaceState(null, "", "/?section=online");
    const user = userEvent.setup();
    function App() {
      const [venueId, setVenueId] = useState("v1");
      return (
        <>
          <button onClick={() => setVenueId("v2")}>Other restaurant</button>
          <SetupView venueId={venueId} role="admin" />
        </>
      );
    }
    renderWithApp(<App />);
    await user.type(await screen.findByLabelText("Lead time (minutes)"), "9");
    expect(screen.getByLabelText("Lead time (minutes)")).toHaveValue("09");

    await user.click(screen.getByRole("button", { name: "Other restaurant" }));
    await waitFor(() => expect(api.calls("GET", "/v1/venues/v2/online-booking")).not.toHaveLength(0));

    await waitFor(() => expect(screen.getByLabelText("Lead time (minutes)")).toHaveValue("0"));
  });
});
