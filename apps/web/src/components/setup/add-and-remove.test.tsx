// Settings > Dining room: "Add" never writes over what is there, and a service chosen for online booking is not removed.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api as staffApi, type Service, type Table } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks, type RecordedRequest } from "@/test/mock-api";
import { OnlineBookingCard } from "./online-booking-card";
import { SetupView } from "./setup-view";

const service = (name: string): Service => ({ name, openStart: "20:00", openEnd: "23:00", days: [1, 2, 3, 4, 5, 6, 7] });
const MESA: Table = { id: "a", name: "Mesa A", seats: 4, zone: "Sala", shape: "round", posX: 0, posY: 0, rotation: 0 };

const STORED = {
  enabled: true,
  bookingKey: "pk_1",
  allowedOrigins: [],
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
/** Answers as the API does: a `createOnly` of what exists is refused, and anything else is written. */
function setup({ names = ["cena", "comida"], online = null as string[] | null, answers = {} as Parameters<typeof mockApi>[0] } = {}) {
  const server = { services: names.map(service), tables: [MESA], online };
  const post =
    <T extends Record<string, unknown>>(list: () => T[], key: keyof T, answer: string, store: (next: T[]) => void) =>
    (req: RecordedRequest) => {
      const { createOnly, ...body } = req.body as T & { createOnly?: boolean };
      const sent = body as unknown as T;
      if (createOnly && list().some((row) => row[key] === sent[key])) return { status: 409, body: { code: "already_exists" } };
      store([...list().filter((row) => row[key] !== sent[key]), sent]);
      return { body: { [answer]: list() } };
    };
  const api = mockApi({
    "GET /v1/venues/v1/services": () => ({ body: { services: server.services } }),
    "GET /v1/venues/v1/tables": () => ({ body: { tables: server.tables } }),
    "GET /v1/venues/v1/online-booking": () => ({ body: { ...STORED, services: server.online } }),
    "POST /v1/venues/v1/services": post<any>(() => server.services, "name", "services", (next) => (server.services = next)),
    "POST /v1/venues/v1/tables": post<any>(() => server.tables, "id", "tables", (next) => (server.tables = next)),
    "DELETE /v1/venues/v1/services/cena": () => {
      server.services = server.services.filter((s) => s.name !== "cena");
      return { body: { services: server.services } };
    },
    ...answers,
  });
  window.history.replaceState(null, "", "/?section=room");
  const { queryClient } = renderWithApp(<SetupView venueId="v1" role="admin" />, { staleTime: 30_000 });
  return { api, server, queryClient };
}

const dialog = () => screen.getByRole("dialog");
const deletes = (api: ReturnType<typeof mockApi>) => api.writes().filter((r) => r.method === "DELETE");

async function addService(user: ReturnType<typeof userEvent.setup>, add: string, name: string, label: string) {
  await user.click(await screen.findByRole("button", { name: add }));
  await user.type(within(dialog()).getByLabelText(label), name);
  await user.click(within(dialog()).getByRole("button", { name: add }));
}

describe("Add, when it exists already", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    useUiStore.setState({ locale: "en" });
    resetApiMocks();
  });

  it.each([
    ["en", "Add service", "Name", "There is already a service with that name. Use another name, or edit that one.", "Service added"],
    ["es", "Añadir servicio", "Nombre", "Ya hay un servicio con ese nombre. Usa otro nombre o edita el que ya está.", "Servicio añadido"],
  ] as const)("says in %s why the service is not added, and leaves it as it was", async (locale, add, label, why, added) => {
    useUiStore.setState({ locale });
    const user = userEvent.setup();
    const { server } = setup();
    const before = structuredClone(server.services);

    await addService(user, add, "cena", label);

    expect(await within(dialog()).findByText(why)).toBeInTheDocument();
    expect(server.services).toEqual(before);
    expect(screen.queryByText(added)).not.toBeInTheDocument();
  });

  it.each([
    ["en", "Add table", "ID", "Name", "There is already a table with that ID. Use another ID, or edit that one.", "Table added"],
    ["es", "Añadir mesa", "ID", "Nombre", "Ya hay una mesa con ese ID. Usa otro ID o edita la que ya está.", "Mesa añadida"],
  ] as const)("says in %s why the table is not added, and leaves it as it was", async (locale, add, id, name, why, added) => {
    useUiStore.setState({ locale });
    const user = userEvent.setup();
    const { server } = setup();
    const before = structuredClone(server.tables);

    await user.click(await screen.findByRole("button", { name: add }));
    await user.type(within(dialog()).getByLabelText(id), "a");
    await user.type(within(dialog()).getByLabelText(name), "Barra");
    await user.click(within(dialog()).getByRole("button", { name: add }));

    expect(await within(dialog()).findByText(why)).toBeInTheDocument();
    expect(server.tables).toEqual(before);
    expect(screen.queryByText(added)).not.toBeInTheDocument();
  });

  it.each([
    ["service", "Add service", { Name: "brunch" }, "Edit cena", "Edit brunch"],
    ["table", "Add table", { ID: "z", Name: "Barra" }, "Edit Mesa A", "Edit Terraza"],
  ] as const)("shows the %s that somebody else added under it a moment before", async (_, add, fill, there, theirs) => {
    const user = userEvent.setup();
    const { server } = setup();
    await screen.findByLabelText(there);
    server.services = [...server.services, service("brunch")];
    server.tables = [...server.tables, { ...MESA, id: "z", name: "Terraza" }];

    await user.click(screen.getByRole("button", { name: add }));
    for (const [label, value] of Object.entries(fill)) await user.type(within(dialog()).getByLabelText(label), value);
    await user.click(within(dialog()).getByRole("button", { name: add }));

    expect(await screen.findByLabelText(theirs)).toBeInTheDocument();
  });

  it("adds with another name once the person changes it", async () => {
    const user = userEvent.setup();
    const { server } = setup();

    await addService(user, "Add service", "cena", "Name");
    await within(dialog()).findByText(/There is already a service/);
    await user.type(within(dialog()).getByLabelText("Name"), " tarde");
    await user.click(within(dialog()).getByRole("button", { name: "Add service" }));

    expect(await screen.findByText("Service added")).toBeInTheDocument();
    expect(server.services.map((s) => s.name)).toEqual(["cena", "comida", "cena tarde"]);
  });

  it("edits an existing one as before, without asking for a new one", async () => {
    const user = userEvent.setup();
    const { api } = setup();

    await user.click(await screen.findByRole("button", { name: "Edit cena" }));
    await user.click(within(dialog()).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Service updated")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Edit Mesa A" }));
    await user.click(within(dialog()).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Table updated")).toBeInTheDocument();

    for (const write of api.writes()) expect(write.body).not.toHaveProperty("createOnly");
  });
});

const UNKNOWN = { en: "We could not confirm that this was saved. Check and try again.", es: "No pudimos confirmar que se haya guardado. Compruébalo e inténtalo de nuevo." };
const FAILED = {
  service: { en: "Could not save the service.", es: "No se pudo guardar el servicio." },
  table: { en: "Could not save the table.", es: "No se pudo guardar la mesa." },
};

describe.each(["en", "es"] as const)("Add, when it does not come back as saved, in %s", (locale) => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    useUiStore.setState({ locale: "en" });
    resetApiMocks();
  });

  const ADDING = {
    service: {
      path: "POST /v1/venues/v1/services",
      add: { en: "Add service", es: "Añadir servicio" },
      fill: { Name: "brunch" } as Record<string, string>,
    },
    table: {
      path: "POST /v1/venues/v1/tables",
      add: { en: "Add table", es: "Añadir mesa" },
      fill: { ID: "z", Name: "Barra" } as Record<string, string>,
    },
  };
  const ANSWERS = [
    ["a cut connection", () => { throw new TypeError("Failed to fetch"); }, "unknown"],
    ["a 502", () => ({ status: 502 }), "unknown"],
    ["a refusal", () => ({ status: 400, body: { code: "refused_for_a_reason_of_its_own" } }), "failed"],
  ] as const;

  it.each((["service", "table"] as const).flatMap((thing) => ANSWERS.map((answer) => [thing, ...answer] as const)))(
    "says what it knows when adding a %s ends in %s",
    async (thing, _answer, handler, says) => {
      useUiStore.setState({ locale });
      const user = userEvent.setup();
      const { path, add, fill } = ADDING[thing];
      setup({ answers: { [path]: handler } });

      await user.click(await screen.findByRole("button", { name: add[locale] }));
      for (const [label, value] of Object.entries(fill)) {
        await user.type(within(dialog()).getByLabelText(label === "Name" && locale === "es" ? "Nombre" : label), value);
      }
      await user.click(within(dialog()).getByRole("button", { name: add[locale] }));

      const [shown, absent] = says === "unknown" ? [UNKNOWN[locale], FAILED[thing][locale]] : [FAILED[thing][locale], UNKNOWN[locale]];
      expect(await screen.findByText(shown)).toBeInTheDocument();
      expect(screen.queryByText(absent)).not.toBeInTheDocument();
      expect(dialog()).toBeInTheDocument();
    },
  );
});

describe.each(["service", "table"] as const)("Add a %s, when the answer is lost", (thing) => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    resetApiMocks();
  });

  const { add, list, fill, there, saved } = {
    service: { add: "Add service", list: "services", fill: { Name: "brunch" }, there: "Edit cena", saved: "Edit brunch" },
    table: { add: "Add table", list: "tables", fill: { ID: "z", Name: "Terraza" }, there: "Edit Mesa A", saved: "Edit Terraza" },
  }[thing];
  const save = (server: { services: Service[]; tables: Table[] }) => {
    if (thing === "service") server.services.push(service("brunch"));
    else server.tables.push({ ...MESA, id: "z", name: "Terraza" });
  };

  async function send(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByLabelText(there);
    await user.click(screen.getByRole("button", { name: add }));
    for (const [label, value] of Object.entries(fill)) await user.type(within(dialog()).getByLabelText(label), value);
    await user.click(within(dialog()).getByRole("button", { name: add }));
    expect(await screen.findByText(UNKNOWN.en)).toBeInTheDocument();
  }
  const typed = () => Object.keys(fill).map((label) => (within(dialog()).getByLabelText(label) as HTMLInputElement).value);

  it("shows what was saved, without closing the dialog or clearing it", async () => {
    const user = userEvent.setup();
    const { server } = setup({
      answers: {
        [`POST /v1/venues/v1/${list}`]: () => {
          save(server);
          throw new TypeError("Failed to fetch");
        },
      },
    });

    await send(user);

    expect(await screen.findByLabelText(saved)).toBeInTheDocument();
    expect(typed()).toEqual(Object.values(fill));
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText(saved)).toBeInTheDocument();
  });

  it("keeps the notice, what was typed and the list on screen when reading the list fails too", async () => {
    const user = userEvent.setup();
    let lost = false;
    let askedAgain = 0;
    const { queryClient } = setup({
      answers: {
        [`POST /v1/venues/v1/${list}`]: () => {
          lost = true;
          throw new TypeError("Failed to fetch");
        },
        [`GET /v1/venues/v1/${list}`]: () => {
          if (!lost) return { body: { [list]: thing === "service" ? [service("cena")] : [MESA] } };
          askedAgain += 1;
          throw new TypeError("Failed to fetch");
        },
      },
    });

    await send(user);
    await waitFor(() => expect(askedAgain).toBeGreaterThan(0));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.getByText(UNKNOWN.en)).toBeInTheDocument();
    expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
    expect(typed()).toEqual(Object.values(fill));
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText(there)).toBeInTheDocument();
  });
});

describe.each(["en", "es"] as const)("Edit, when the answer is lost, in %s", (locale) => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    useUiStore.setState({ locale: "en" });
    resetApiMocks();
  });

  const EDIT = { en: { open: "Edit", save: "Save changes" }, es: { open: "Editar", save: "Guardar cambios" } };

  it.each([
    ["service", "cena", "services"],
    ["table", "Mesa A", "tables"],
  ] as const)("keeps the text it had for a %s", async (thing, name, list) => {
    useUiStore.setState({ locale });
    const user = userEvent.setup();
    setup({
      answers: {
        [`POST /v1/venues/v1/${list}`]: () => {
          throw new TypeError("Failed to fetch");
        },
      },
    });

    await user.click(await screen.findByRole("button", { name: `${EDIT[locale].open} ${name}` }));
    await user.click(within(dialog()).getByRole("button", { name: EDIT[locale].save }));

    expect(await screen.findByText(FAILED[thing][locale])).toBeInTheDocument();
    expect(screen.queryByText(UNKNOWN[locale])).not.toBeInTheDocument();
  });
});

describe("Remove a service that online booking names", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
    useUiStore.setState({ locale: "en" });
    resetApiMocks();
  });

  it.each([
    ["en", "Remove cena", "cena cannot be removed", /^cena is chosen for online booking.*untick it and save.*add one first\.$/, "Keep service", "Go to online booking"],
    ["es", "Quitar cena", "No se puede quitar cena", /^cena está elegido para la reserva en línea.*desmárcalo y guarda.*añádelo primero\.$/, "Conservar servicio", "Ir a la reserva en línea"],
  ] as const)("says in %s why and what to do first, and removes nothing", async (locale, remove, title, why, keep, go) => {
    useUiStore.setState({ locale });
    const user = userEvent.setup();
    const { api } = setup({ online: ["cena"] });

    await user.click(await screen.findByRole("button", { name: remove }));

    expect(await within(dialog()).findByText(title)).toBeInTheDocument();
    expect(within(dialog()).getByText(why)).toBeInTheDocument();
    expect(within(dialog()).getByRole("button", { name: keep })).toBeInTheDocument();
    await user.click(within(dialog()).getByRole("button", { name: go }));
    expect(window.location.search).toBe("?section=online");
    expect(deletes(api)).toEqual([]);
  });

  it("asks the server again on confirm, so one that was chosen a moment ago stays", async () => {
    const user = userEvent.setup();
    const { api, server } = setup({ online: ["comida"] });

    await user.click(await screen.findByRole("button", { name: "Remove cena" }));
    const confirm = await within(dialog()).findByRole("button", { name: "Remove service" });
    await waitFor(() => expect(confirm).toBeEnabled());
    // Somebody else chooses it while the question is open.
    server.online = ["cena", "comida"];
    await user.click(confirm);

    expect(await within(dialog()).findByText("cena cannot be removed")).toBeInTheDocument();
    expect(deletes(api)).toEqual([]);
    expect(screen.queryByText("Service removed")).not.toBeInTheDocument();
  });

  it.each([
    ["en", "a cut connection", "Remove cena", "Remove service", "Could not remove."],
    ["es", "a cut connection", "Quitar cena", "Quitar servicio", "No se pudo quitar."],
    ["en", "a server error", "Remove cena", "Remove service", "Something went wrong on our side. Try again in a moment."],
    ["es", "a server error", "Quitar cena", "Quitar servicio", "Algo ha fallado por nuestra parte. Inténtalo de nuevo en un momento."],
  ] as const)("in %s, removes nothing and says so when reading the online booking settings ends in %s", async (locale, failure, remove, confirmLabel, says) => {
    useUiStore.setState({ locale });
    const user = userEvent.setup();
    const { api, server } = setup({
      online: ["cena"],
      answers: {
        "GET /v1/venues/v1/online-booking": () => {
          if (failure === "a cut connection") throw new TypeError("Failed to fetch");
          return { status: 500, body: { code: "transient" } };
        },
      },
    });

    await user.click(await screen.findByRole("button", { name: remove }));
    const confirm = await within(dialog()).findByRole("button", { name: confirmLabel });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(deletes(api)).toEqual([]);
    expect(await screen.findByText(says)).toBeInTheDocument();
    expect(server.services.map((s) => s.name)).toEqual(["cena", "comida"]);
  });

  it("looks at what is chosen on confirm, not at a read from before that has not come back", async () => {
    const user = userEvent.setup();
    const settings = (services: string[]) => ({ ...STORED, services });
    const read = vi.spyOn(staffApi, "getOnlineBooking").mockResolvedValueOnce(settings(["comida"]));
    const { api, queryClient } = setup();
    const bin = await screen.findByRole("button", { name: "Remove cena" });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    read.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(settings(["cena", "comida"]));

    await user.click(bin);
    await user.click(await within(dialog()).findByRole("button", { name: "Remove service" }));

    expect(await within(dialog()).findByText("cena cannot be removed")).toBeInTheDocument();
    expect(deletes(api)).toEqual([]);
  });

  it("cannot be confirmed until the online booking settings are read", async () => {
    const user = userEvent.setup();
    let answer!: (settings: Awaited<ReturnType<typeof staffApi.getOnlineBooking>>) => void;
    vi.spyOn(staffApi, "getOnlineBooking").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    setup();

    await user.click(await screen.findByRole("button", { name: "Remove cena" }));
    const confirm = await within(dialog()).findByRole("button", { name: "Remove service" });
    expect(confirm).toBeDisabled();
    answer({ ...STORED, services: null });

    await waitFor(() => expect(confirm).toBeEnabled());
  });

  it.each([
    ["one that is not chosen", ["comida"]],
    ["any one while every service is bookable", null],
  ])("removes %s as before", async (_, online) => {
    const user = userEvent.setup();
    const { api } = setup({ online });

    await user.click(await screen.findByRole("button", { name: "Remove cena" }));
    const confirm = await within(dialog()).findByRole("button", { name: "Remove service" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    expect(await screen.findByText("Service removed")).toBeInTheDocument();
    expect(deletes(api)).toHaveLength(1);
  });
});

describe("Remove a service without a connection", () => {
  let up = true;
  /** The connection as the browser tells it, with every request failing while it is gone. */
  const wifi = (on: boolean) => {
    up = on;
    act(() => void window.dispatchEvent(new Event(on ? "online" : "offline")));
  };
  afterEach(() => {
    wifi(true);
    window.history.replaceState(null, "", "/");
    useUiStore.setState({ locale: "en" });
    resetApiMocks();
  });

  /** "Remove cena", confirmed, with the connection `gone` before the bin is touched. */
  async function confirmed({ remove = "Remove cena", confirmLabel = "Remove service", gone = true } = {}, answers = {}) {
    const user = userEvent.setup();
    const { api, server, queryClient } = setup({ names: ["cena", "comida", "brunch"], online: ["comida"], answers });
    const answered = fetch;
    vi.stubGlobal("fetch", (...request: Parameters<typeof fetch>) => (up ? answered(...request) : Promise.reject(new TypeError("Failed to fetch"))));
    const bin = await screen.findByRole("button", { name: remove });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    if (gone) wifi(false);
    await user.click(bin);
    const confirm = await within(dialog()).findByRole("button", { name: confirmLabel });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    const back = async () => {
      wifi(true);
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    };
    return { api, server, user, back };
  }

  it.each([
    ["en", "Remove cena", "Remove service", "Could not remove."],
    ["es", "Quitar cena", "Quitar servicio", "No se pudo quitar."],
  ] as const)("says in %s that it was not removed, and removes nothing when the connection is back", async (locale, remove, confirmLabel, says) => {
    useUiStore.setState({ locale });
    const { api, server, user, back } = await confirmed({ remove, confirmLabel });

    expect(await screen.findByText(says)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await back();
    expect(deletes(api)).toEqual([]);

    await user.click(screen.getByRole("button", { name: remove }));
    const confirm = await within(dialog()).findByRole("button", { name: confirmLabel });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByText("cena")).not.toBeInTheDocument());
    expect(server.services.map((s) => s.name)).toEqual(["comida", "brunch"]);
    expect(deletes(api)).toHaveLength(1);
  });

  it("does not remove it later, when the bin of another one is touched", async () => {
    const { api, user, back } = await confirmed();
    await back();
    await user.keyboard("{Escape}");

    await user.click(await screen.findByRole("button", { name: "Remove brunch" }));

    const confirm = await within(dialog()).findByRole("button", { name: "Remove service" });
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(within(dialog()).getByText("Remove brunch?")).toBeInTheDocument();
    expect(deletes(api)).toEqual([]);
  });

  it("does not remove it later, when the connection goes and comes back again", async () => {
    const { api, user, back } = await confirmed();
    await back();
    await user.keyboard("{Escape}");

    wifi(false);
    await back();

    expect(await screen.findByRole("button", { name: "Remove cena" })).toBeInTheDocument();
    expect(deletes(api)).toEqual([]);
  });

  it.each(["en", "es"] as const)("says in %s that it does not know when the connection goes with the removal sent, and reads the list again", async (locale) => {
    useUiStore.setState({ locale });
    const words = { en: ["Remove cena", "Remove service", "Could not remove."], es: ["Quitar cena", "Quitar servicio", "No se pudo quitar."] }[locale];
    const [remove, confirmLabel, failed] = words as [string, string, string];
    let left = ["cena", "comida", "brunch"];
    const { api, back } = await confirmed(
      { remove, confirmLabel, gone: false },
      {
        "GET /v1/venues/v1/services": () => ({ body: { services: left.map(service) } }),
        "DELETE /v1/venues/v1/services/cena": () => {
          left = ["comida", "brunch"];
          wifi(false);
          throw new TypeError("Failed to fetch");
        },
      },
    );

    expect(await screen.findByText(UNKNOWN[locale])).toBeInTheDocument();
    expect(screen.queryByText(failed)).not.toBeInTheDocument();
    expect(screen.getByText("cena")).toBeInTheDocument();
    await back();

    await waitFor(() => expect(screen.queryByText("cena")).not.toBeInTheDocument());
    expect(deletes(api)).toHaveLength(1);
  });

  it("says that it was not removed when the server refuses", async () => {
    const refusal = { status: 400, body: { code: "refused_for_a_reason_of_its_own" } };
    await confirmed({ gone: false }, { "DELETE /v1/venues/v1/services/cena": refusal });

    expect(await screen.findByText("Could not remove.")).toBeInTheDocument();
    expect(screen.queryByText(UNKNOWN.en)).not.toBeInTheDocument();
    expect(screen.getByText("cena")).toBeInTheDocument();
  });
});

const PUT = "/v1/venues/v1/online-booking";

/** The online card of a venue with `names`, whose stored list is `chosen`. A sent list is checked, as the API does. */
function card(names: string[], chosen: string[]) {
  const server = { services: names.map(service), stored: { ...STORED, services: chosen as string[] | null } };
  const api = mockApi({
    "GET /v1/venues/v1/services": () => ({ body: { services: server.services } }),
    [`GET ${PUT}`]: () => ({ body: server.stored }),
    [`PUT ${PUT}`]: (req) => {
      const update = req.body as Partial<typeof server.stored>;
      if (update.services?.some((n) => !server.services.some((s) => s.name === n))) return { status: 400, body: { code: "invalid_request" } };
      server.stored = { ...server.stored, ...update };
      return { body: { ...server.stored, warnings: [] } };
    },
  });
  renderWithApp(<OnlineBookingCard venueId="v1" />, { staleTime: 30_000 });
  const sent = () => api.calls("PUT", PUT).map((r) => r.body);
  return { server, sent };
}

const saveButton = () => screen.getByRole("button", { name: "Save online booking" });

describe("Online booking settings whose list names a deleted service", () => {
  afterEach(() => resetApiMocks());

  it("turns online booking off without sending the list", async () => {
    const user = userEvent.setup();
    const { sent } = card(["comida"], ["cena"]);
    await screen.findByLabelText("comida");

    await user.click(screen.getByLabelText("Accept online bookings"));
    await user.click(saveButton());

    expect(await screen.findByText("Online booking saved")).toBeInTheDocument();
    expect(sent()).toEqual([{ enabled: false }]);
  });
});

/** Settings opened at Online, then the bin of a service in Dining room. The other person writes to `server` directly. */
async function onlineThenBin(names: string[], chosen: string[] | null) {
  const server = { names, stored: { ...STORED, services: chosen } };
  const api = mockApi({
    "GET /v1/venues/v1/services": () => ({ body: { services: server.names.map(service) } }),
    "GET /v1/venues/v1/tables": () => ({ body: { tables: [] } }),
    "DELETE /v1/venues/v1/services/brunch": () => {
      server.names = server.names.filter((name) => name !== "brunch");
      return { body: { services: server.names.map(service) } };
    },
    [`GET ${PUT}`]: () => ({ body: server.stored }),
    [`PUT ${PUT}`]: (req) => {
      server.stored = { ...server.stored, ...(req.body as Partial<typeof server.stored>) };
      return { body: { ...server.stored, warnings: [] } };
    },
  });
  window.history.replaceState(null, "", "/?section=online");
  const user = userEvent.setup();
  // The time the app keeps what it read, so a screen left open is as old here as there.
  renderWithApp(<SetupView venueId="v1" role="admin" />, { staleTime: 30_000 });
  const lead = await screen.findByLabelText("Lead time (minutes)");
  await screen.findByLabelText(names[0]);
  return {
    server,
    user,
    lead,
    sent: () => api.calls("PUT", PUT).map((r) => r.body),
    async bin(name: string, answer: string) {
      await user.click(screen.getByRole("tab", { name: "Dining room" }));
      await user.click(await screen.findByRole("button", { name: `Remove ${name}` }));
      const reply = await within(await screen.findByRole("dialog")).findByRole("button", { name: answer });
      await waitFor(() => expect(reply).toBeEnabled());
      await user.click(reply);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      if (answer !== "Go to online booking") await user.click(screen.getByRole("tab", { name: "Online" }));
    },
  };
}

describe("The bin of a service, while the online booking form is open", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    resetApiMocks();
  });

  it.each([
    ["comida", "Keep service"],
    ["comida", "Go to online booking"],
    ["brunch", "Remove service"],
  ])("keeps what was typed and ticked after the bin of %s and '%s'", async (name, answer) => {
    const { server, user, lead, bin } = await onlineThenBin(["cena", "comida", "brunch", "privado"], ["cena", "comida"]);
    await user.clear(lead);
    await user.type(lead, "90");
    await user.click(screen.getByLabelText("privado"));
    server.stored = { ...server.stored, maxPartySize: 6 };

    await bin(name, answer);

    expect(lead).toHaveValue("90");
    expect(screen.getByLabelText("privado")).toBeChecked();
  });

  it.each(["Keep service", "Go to online booking"])(
    "leaves closed what somebody else added and closed, after '%s' and a save of another setting",
    async (answer) => {
      const { server, user, lead, bin, sent } = await onlineThenBin(["cena", "comida"], null);
      server.names = ["cena", "comida", "privado"];
      server.stored = { ...server.stored, services: ["cena", "comida"] };

      await bin("comida", answer);
      await user.clear(lead);
      await user.type(lead, "15");
      await user.click(saveButton());

      expect(await screen.findByText("Online booking saved")).toBeInTheDocument();
      expect(sent()).toEqual([{ leadTimeMinutes: 15 }]);
      expect(server.stored.services).toEqual(["cena", "comida"]);
    },
  );
});
