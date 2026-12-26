import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { FloorItem, Table } from "@/lib/api";
import { tableBounds } from "@/components/floor/floor-canvas";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { FloorEditor } from "./floor-editor";

const table = (id: string, name: string, zone: string, posX: number, posY: number): Table =>
  ({ id, name, zone, posX, posY, seats: 4, shape: "square", rotation: 0 }) as Table;

const item = (id: string, label: string, posX: number, posY: number, width = 120, height = 40): FloorItem =>
  ({ id, type: "bar", label, posX, posY, width, height, rotation: 0 }) as FloorItem;

const TABLES = [
  table("s1", "Table 1", "Sala", 0, 0),
  table("s2", "Table 2", "Sala", 120, 0),
  table("t1", "Patio 1", "Terraza", 600, 400),
  table("t2", "Patio 2", "Terraza", 760, 400),
  table("n1", "Loose 1", "", 1400, 0),
];

// "Hedge" sits just under the Terraza, "Counter" by the Sala, and "Wall" runs from far left into the Terraza.
const ITEMS = [item("hedge", "Hedge", 600, 496), item("counter", "Counter", 0, 120), item("wall", "Wall", 0, 360, 900, 16)];

const TABLES_PATH = "/v1/venues/v1/tables";
const ITEMS_PATH = "/v1/venues/v1/floor-items";

type Routes = Parameters<typeof mockApi>[0];

/** A server that keeps what is written to it, but for what `routes` answers. */
function setup({ tables = TABLES, items = ITEMS, routes: over = {} }: { tables?: Table[]; items?: FloorItem[]; routes?: Routes } = {}) {
  const state = { tables: structuredClone(tables), items: structuredClone(items) };
  const patch = <T extends { id: string; posX: number; posY: number }>(list: T[], id: string, body: Record<string, number>) => {
    const { x, y, ...rest } = body;
    return list.map((o) => (o.id === id ? { ...o, ...rest, posX: x ?? o.posX, posY: y ?? o.posY } : o));
  };
  const routes: Routes = {
    [`GET ${TABLES_PATH}`]: () => ({ body: { tables: state.tables } }),
    [`GET ${ITEMS_PATH}`]: () => ({ body: { items: state.items } }),
    [`POST ${ITEMS_PATH}`]: (req) => {
      const body = req.body as Partial<FloorItem>;
      state.items = [...state.items, { posX: 0, posY: 0, rotation: 0, ...body, id: `new${state.items.length}` } as FloorItem];
      return { status: 201, body: { items: state.items } };
    },
  };
  for (const { id } of tables) {
    routes[`PATCH ${TABLES_PATH}/${id}`] = (req) => {
      if (!state.tables.some((t) => t.id === id)) return { status: 404, body: { code: "table_not_found" } };
      state.tables = patch(state.tables, id, req.body as Record<string, number>);
      return { body: { tables: state.tables } };
    };
  }
  for (const { id } of items) {
    routes[`PATCH ${ITEMS_PATH}/${id}`] = (req) => {
      if (!state.items.some((i) => i.id === id)) return { status: 404, body: { code: "floor_item_not_found" } };
      state.items = patch(state.items, id, req.body as Record<string, number>);
      return { body: { items: state.items } };
    };
    routes[`DELETE ${ITEMS_PATH}/${id}`] = () => {
      state.items = state.items.filter((i) => i.id !== id);
      return { body: { items: state.items } };
    };
  }
  const api = mockApi({ ...routes, ...over });
  const view = renderWithApp(<FloorEditor venueId="v1" />);
  const written = () => api.writes().map((r) => [r.method, r.path, r.body]);
  return { api, state, view, written, user: userEvent.setup() };
}

const picker = () => screen.findByRole("group", { name: /^(Zone|Zona)$/ });
const zoneButton = async (name: RegExp) => within(await picker()).getByRole("button", { name });
const object = (name: string) => screen.getByRole("group", { name });
const onPlan = () =>
  ["Table 1", "Table 2", "Patio 1", "Patio 2", "Loose 1", "Hedge", "Counter", "Wall"].filter((name) =>
    screen.queryByRole("group", { name }),
  );
const canvas = () => screen.getByTestId("floor-canvas");
/** Where the plan's own corner is drawn: what moving the picture would change. */
const corner = (name = "Patio 1") => {
  const layer = object(name).parentElement as HTMLElement;
  return [layer.style.left, layer.style.top];
};

async function chooseZone(name: RegExp) {
  const ctx = userEvent.setup();
  await ctx.click(await zoneButton(name));
  await screen.findByRole("group", { name: "Patio 1" });
}

function drag(name: string, dx: number, dy: number, { release = true } = {}) {
  const node = object(name);
  fireEvent.pointerDown(node, { clientX: 300, clientY: 200 });
  fireEvent.pointerMove(node, { clientX: 300 + dx, clientY: 200 + dy });
  if (release) fireEvent.pointerUp(node);
}

/** A screen `width` px wide, which jsdom does not measure. */
function screenOf(width: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly cb: () => void) {}
      observe() {
        this.cb();
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
}

beforeEach(() => window.history.replaceState(null, "", "/?view=setup&section=room"));
afterEach(() => {
  resetApiMocks();
  vi.restoreAllMocks();
  useUiStore.setState({ locale: "en" });
  window.history.replaceState(null, "", "/");
});

describe("the zones of the room editor", () => {
  it("offers all, each zone and the tables with none, with how many tables each has", async () => {
    setup();
    const buttons = within(await picker()).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["All 55 tables", "Sala 22 tables", "Terraza 22 tables", "No zone 11 table"]);
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
    expect(onPlan()).toHaveLength(8);
  });

  it("reads in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    setup();
    const buttons = within(await picker()).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Todas 55 mesas", "Sala 22 mesas", "Terraza 22 mesas", "Sin zona 11 mesa"]);
    await userEvent.setup().click(buttons[2]!);
    expect(await screen.findByText("2 elementos de la sala no son de esta zona. Edítalos en Todas.")).toBeInTheDocument();
  });

  it.each([
    ["in one zone", TABLES.slice(0, 2)],
    ["with none", [table("a", "Table 1", "", 0, 0), table("b", "Table 2", "", 120, 0)]],
  ])("offers nothing when every table is %s", async (_, tables) => {
    setup({ tables });
    await screen.findByRole("group", { name: "Table 1" });
    expect(screen.queryByRole("group", { name: "Zone" })).not.toBeInTheDocument();
  });

  it("shows a zone's tables and the elements beside them, and says how many are edited elsewhere", async () => {
    const { written } = setup();
    (await zoneButton(/^Terraza/)).focus();
    await userEvent.setup().keyboard("{Enter}");
    await screen.findByRole("group", { name: "Patio 1" });
    expect(onPlan()).toEqual(["Patio 1", "Patio 2", "Hedge"]);
    // The wall that runs through is drawn as surroundings: no tab stop and no handles.
    expect(canvas().querySelector('[data-item-id="wall"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Delete Wall" })).not.toBeInTheDocument();
    // Drawn after a window or a door on it, as the server may list it, it must not cover them.
    expect(canvas().querySelector('[data-item-id="wall"]')).toHaveClass("pointer-events-none");
    expect(object("Hedge")).not.toHaveClass("pointer-events-none");
    expect(canvas().querySelector('[data-item-id="counter"]')).toBeNull();
    expect(screen.getByText("2 room elements are not part of this zone. Edit them in All.")).toBeInTheDocument();
    await userEvent.setup().click(await zoneButton(/^All/));
    expect(onPlan()).toHaveLength(8);
    expect(corner()).toEqual(["0px", "0px"]);
    expect(written()).toEqual([]);
  });

  it("keeps its own choice in the address, apart from the floor view's, and through a reload", async () => {
    window.history.replaceState(null, "", "/?view=setup&zone=Sala&zoneVenue=v1");
    const { view } = setup();
    expect(await zoneButton(/^All/)).toHaveAttribute("aria-pressed", "true");
    await chooseZone(/^Terraza/);
    const query = new URLSearchParams(window.location.search);
    expect([query.get("editZone"), query.get("editZoneVenue"), query.get("zone")]).toEqual(["Terraza", "v1", "Sala"]);
    view.unmount();
    renderWithApp(<FloorEditor venueId="v1" />);
    expect(await zoneButton(/^Terraza/)).toHaveAttribute("aria-pressed", "true");
  });
});

describe("editing inside a zone writes the plan's own coordinates", () => {
  it("adds the distance dragged to the saved position of a table, and writes nothing else", async () => {
    const { written, state } = setup();
    await chooseZone(/^Terraza/);
    // The picture starts well inside the plan, so a position read off the screen would be hundreds of pixels out.
    expect(corner()).not.toEqual(["0px", "0px"]);
    drag("Patio 1", 40, 24);
    await waitFor(() => expect(written()).toEqual([["PATCH", `${TABLES_PATH}/t1`, { x: 640, y: 424 }]]));
    expect(state.tables.filter((t) => t.id !== "t1")).toEqual(TABLES.filter((t) => t.id !== "t1"));
    expect(state.items).toEqual(ITEMS);
  });

  it("does the same for an element, and for a second drag before the first has been read back", async () => {
    const { written } = setup();
    await chooseZone(/^Terraza/);
    drag("Hedge", 16, 8);
    drag("Hedge", 16, 8);
    await waitFor(() =>
      expect(written()).toEqual([
        ["PATCH", `${ITEMS_PATH}/hedge`, { x: 616, y: 504 }],
        ["PATCH", `${ITEMS_PATH}/hedge`, { x: 632, y: 512 }],
      ]),
    );
  });

  it("divides the distance by the zoom when the zone is shrunk", async () => {
    // The Terraza's picture is 96 + 240 + 96 px wide or so: this screen shrinks it.
    screenOf(360);
    const { written } = setup();
    await chooseZone(/^Terraza/);
    const scale = Number(/scale\((.+)\)/.exec(canvas().style.transform)![1]);
    expect(scale).toBeLessThan(1);
    drag("Patio 1", 80 * scale, 40 * scale);
    await waitFor(() => expect(written()).toEqual([["PATCH", `${TABLES_PATH}/t1`, { x: 680, y: 440 }]]));
  });

  it("moves with the arrows and announces the saved position", async () => {
    const { written } = setup();
    await chooseZone(/^Terraza/);
    fireEvent.keyDown(object("Patio 1"), { key: "ArrowRight", shiftKey: true });
    expect(screen.getByText("Patio 1: position 632, 400")).toBeInTheDocument();
    await waitFor(() => expect(written()).toEqual([["PATCH", `${TABLES_PATH}/t1`, { x: 632, y: 400 }]]));
  });

  it("rotates, resizes and deletes, each writing that alone", async () => {
    const { written, user } = setup();
    await chooseZone(/^Terraza/);
    await user.click(screen.getByRole("button", { name: "Rotate Patio 2" }));
    const handle = within(object("Hedge")).getByTitle("Resize");
    fireEvent.pointerDown(handle, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(handle, { clientX: 140, clientY: 116 });
    fireEvent.pointerUp(handle);
    await user.click(screen.getByRole("button", { name: "Delete Hedge" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(written()).toEqual([
        ["PATCH", `${TABLES_PATH}/t2`, { rotation: 90 }],
        ["PATCH", `${ITEMS_PATH}/hedge`, { width: 160, height: 56 }],
        ["DELETE", `${ITEMS_PATH}/hedge`, undefined],
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("group", { name: "Hedge" })).not.toBeInTheDocument());
  });

  it("turns twice for two clicks made before the first has been read back", async () => {
    const { written } = setup();
    await chooseZone(/^Terraza/);
    for (const name of ["Rotate Patio 2", "Rotate Hedge"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      fireEvent.click(screen.getByRole("button", { name }));
    }
    await waitFor(() =>
      expect(written()).toEqual([
        ["PATCH", `${TABLES_PATH}/t2`, { rotation: 90 }],
        ["PATCH", `${TABLES_PATH}/t2`, { rotation: 180 }],
        ["PATCH", `${ITEMS_PATH}/hedge`, { rotation: 90 }],
        ["PATCH", `${ITEMS_PATH}/hedge`, { rotation: 180 }],
      ]),
    );
  });

  it("writes nothing for a press without a move", async () => {
    const { written } = setup();
    await chooseZone(/^Terraza/);
    fireEvent.pointerDown(object("Patio 1"), { clientX: 300, clientY: 200 });
    fireEvent.pointerUp(object("Patio 1"));
    expect(written()).toEqual([]);
  });
});

describe("the picture of a zone while it is edited", () => {
  it("grows to the right and below without moving or changing zoom, during the drag and after it is read back", async () => {
    screenOf(360);
    const { api } = setup();
    await chooseZone(/^Terraza/);
    const before = { corner: corner(), transform: canvas().style.transform, width: parseFloat(canvas().style.width) };
    drag("Patio 2", 200, 160, { release: false });
    expect(corner()).toEqual(before.corner);
    expect(canvas().style.transform).toBe(before.transform);
    expect(parseFloat(canvas().style.width)).toBeGreaterThan(before.width);
    fireEvent.pointerUp(object("Patio 2"));
    await waitFor(() => expect(api.calls("GET", TABLES_PATH).length).toBeGreaterThan(1));
    await act(async () => {});
    expect(corner()).toEqual(before.corner);
    expect(canvas().style.transform).toBe(before.transform);
    // No longer all on screen, so it does not claim to be.
    expect(screen.getByText("Scroll sideways for the rest")).toBeInTheDocument();
  });

  it("keeps still when a table is dragged inward, away from an edge", async () => {
    const { api } = setup();
    await chooseZone(/^Terraza/);
    const before = { corner: corner(), width: canvas().style.minWidth, height: canvas().style.height };
    drag("Patio 2", -160, 0);
    await waitFor(() => expect(api.calls("GET", TABLES_PATH).length).toBeGreaterThan(1));
    await act(async () => {});
    expect({ corner: corner(), width: canvas().style.minWidth, height: canvas().style.height }).toEqual(before);
  });

  it("stops a drag at its left and top edge, then gives more room when asked", async () => {
    const { written, user } = setup();
    await chooseZone(/^Terraza/);
    const before = corner();
    expect(screen.queryByRole("button", { name: "More room" })).not.toBeInTheDocument();
    drag("Patio 1", -2000, -2000);
    await waitFor(() => expect(written()).toHaveLength(1));
    const first = written()[0]![2] as { x: number; y: number };
    // Beyond where it started, short of the plan's corner, and still inside the picture, which has not moved.
    expect(first.x).toBeGreaterThan(450);
    expect(first.x).toBeLessThan(600);
    expect(first.y).toBeGreaterThan(250);
    expect(first.y).toBeLessThan(400);
    expect(corner()).toEqual(before);
    expect(first.x + parseFloat(before[0]!)).toBeGreaterThanOrEqual(0);
    expect(first.y + parseFloat(before[1]!)).toBeGreaterThanOrEqual(0);

    await user.click(screen.getByRole("button", { name: "More room" }));
    expect(corner()).not.toEqual(before);
    drag("Patio 1", -2000, -2000);
    await waitFor(() => expect(written()).toHaveLength(2));
    const second = written()[1]![2] as { x: number; y: number };
    expect(second.x).toBeLessThan(first.x);
    expect(second.y).toBeLessThan(first.y);
  });

  it("keeps the focus on what was stopped when more room is asked for", async () => {
    const { user } = setup();
    await chooseZone(/^Terraza/);
    drag("Patio 1", -2000, 0);
    const more = screen.getByRole("button", { name: "More room" });
    more.focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("button", { name: "More room" })).not.toBeInTheDocument();
    expect(object("Patio 1")).toHaveFocus();
  });

  it("does not say the view ends after the arrows, which go on past it", async () => {
    setup();
    await chooseZone(/^Terraza/);
    for (let i = 0; i < 12; i++) fireEvent.keyDown(object("Patio 1"), { key: "ArrowLeft", shiftKey: true });
    expect(screen.queryByText("The view of this zone ends here.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More room" })).not.toBeInTheDocument();
    drag("Patio 1", -2000, 0);
    expect(screen.getByText("The view of this zone ends here.")).toBeInTheDocument();
    fireEvent.keyDown(object("Patio 1"), { key: "ArrowLeft" });
    expect(screen.queryByText("The view of this zone ends here.")).not.toBeInTheDocument();
  });

  it("says the view ends in a status that was there before the words", async () => {
    setup();
    await chooseZone(/^Terraza/);
    const before = screen.getAllByRole("status");
    drag("Patio 1", -2000, 0);
    expect(before).toContain(screen.getByText("The view of this zone ends here."));
  });

  it("offers no more room after a drag that stayed inside", async () => {
    setup();
    await chooseZone(/^Terraza/);
    drag("Patio 1", -16, 0);
    expect(screen.queryByRole("button", { name: "More room" })).not.toBeInTheDocument();
  });

  it("goes down to the plan's own corner and no further", async () => {
    const { written } = setup();
    await userEvent.setup().click(await zoneButton(/^Sala/));
    await screen.findByRole("group", { name: "Table 1" });
    drag("Table 2", -2000, -2000);
    await waitFor(() => expect(written()).toEqual([["PATCH", `${TABLES_PATH}/s2`, { x: 0, y: 0 }]]));
    expect(screen.queryByRole("button", { name: "More room" })).not.toBeInTheDocument();
  });

  it("does not shift when a table lands on the plan's corner, its chairs past it", async () => {
    const { api } = setup();
    await userEvent.setup().click(await zoneButton(/^Sala/));
    await screen.findByRole("group", { name: "Table 1" });
    const before = corner("Table 1");
    drag("Table 2", -2000, -2000);
    await waitFor(() => expect(api.calls("GET", TABLES_PATH).length).toBeGreaterThan(1));
    await act(async () => {});
    expect(corner("Table 1")).toEqual(before);
  });

  it("follows the arrows past its edge, so the keyboard reaches the whole plan", async () => {
    const { written } = setup();
    await chooseZone(/^Terraza/);
    const before = parseFloat(corner()[0]!);
    for (let i = 0; i < 10; i++) fireEvent.keyDown(object("Patio 1"), { key: "ArrowLeft", shiftKey: true });
    expect(screen.getByText("Patio 1: position 280, 400")).toBeInTheDocument();
    // The corner moved with it, and the table is still inside.
    expect(parseFloat(corner()[0]!)).toBeGreaterThan(before);
    expect(280 + parseFloat(corner()[0]!)).toBeGreaterThanOrEqual(0);
    await waitFor(() => expect(written()).toHaveLength(10));
  });
});

describe("the room's elements in a zone", () => {
  async function addElement(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(screen.getByRole("combobox", { name: "Add element" }));
    await user.click(await screen.findByRole("option", { name }));
  }

  it("adds an element under the zone's tables, where it can be seen", async () => {
    const { written, user } = setup();
    await chooseZone(/^Terraza/);
    await addElement(user, "Kitchen");
    await screen.findByRole("group", { name: "Kitchen" });
    expect(written()).toEqual([
      ["POST", ITEMS_PATH, { type: "kitchen", label: "Kitchen", width: 120, height: 80, posX: 736, posY: expect.any(Number) }],
    ]);
    const { posY } = written()[0]![2] as { posY: number };
    expect(posY).toBeGreaterThan(480);
    expect(posY).toBeLessThan(520);
    const node = object("Kitchen");
    const layer = node.parentElement as HTMLElement;
    expect(parseFloat(node.style.left) + parseFloat(layer.style.left)).toBeGreaterThanOrEqual(0);
    expect(posY + 80 + parseFloat(layer.style.top)).toBeLessThanOrEqual(parseFloat(canvas().style.height));
  });

  it("does not put two elements added in a row on the same spot", async () => {
    const { written, user, state } = setup();
    await chooseZone(/^Terraza/);
    // The server has not answered the first when the second is asked for.
    const answer = globalThis.fetch;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const reply = await answer(input, init);
      if (init?.method === "POST") await gate;
      else if (state.items.length > ITEMS.length) await gate;
      return reply;
    });
    await addElement(user, "Kitchen");
    await addElement(user, "Bar");
    release();
    await waitFor(() => expect(written()).toHaveLength(2));
    const [a, b] = written().map((w) => w[2] as { posX: number; posY: number; width: number; height: number });
    const apart = a!.posX + a!.width <= b!.posX || b!.posX + b!.width <= a!.posX || a!.posY + a!.height <= b!.posY || b!.posY + b!.height <= a!.posY;
    expect(apart).toBe(true);
  });

  it("does not put a new element under a table of another zone or of none", async () => {
    // Loose 1 and a Sala table sit just where the Terraza's next element would go.
    const tables = [...TABLES, table("x1", "Loose 2", "", 700, 490), table("x2", "Table 3", "Sala", 800, 480)];
    const { written, user } = setup({ tables });
    await chooseZone(/^Terraza/);
    await addElement(user, "Kitchen");
    await waitFor(() => expect(written()).toHaveLength(1));
    const body = written()[0]![2] as { posX: number; posY: number; width: number; height: number };
    const box = { left: body.posX, top: body.posY, right: body.posX + body.width, bottom: body.posY + body.height };
    for (const other of tables) {
      const b = tableBounds(other);
      expect(box.left < b.right && b.left < box.right && box.top < b.bottom && b.top < box.bottom, other.name).toBe(false);
    }
  });

  it("leaves the place to the server when every zone is on screen", async () => {
    const { written, user } = setup();
    await screen.findByRole("group", { name: "Patio 1" });
    await addElement(user, "Kitchen");
    await waitFor(() => expect(written()).toEqual([["POST", ITEMS_PATH, { type: "kitchen", label: "Kitchen", width: 120, height: 80 }]]));
  });

  it("keeps an element dragged far from the tables on screen and says so, until the zone is left", async () => {
    const { api, user } = setup();
    await chooseZone(/^Terraza/);
    expect(screen.queryByText(/Away from this zone's tables/)).not.toBeInTheDocument();
    drag("Hedge", 600, 400);
    expect(await screen.findByText("Away from this zone's tables: Hedge. Shown here until you leave the zone, then in All.")).toBeInTheDocument();
    await waitFor(() => expect(api.calls("GET", ITEMS_PATH).length).toBeGreaterThan(1));
    expect(object("Hedge").style.left).toBe("1200px");
    await user.click(await zoneButton(/^All/));
    await user.click(await zoneButton(/^Terraza/));
    await screen.findByRole("group", { name: "Patio 1" });
    expect(screen.queryByRole("group", { name: "Hedge" })).not.toBeInTheDocument();
    expect(screen.getByText("3 room elements are not part of this zone. Edit them in All.")).toBeInTheDocument();
  });
});

describe("tables changed in the list while a zone is on screen", () => {
  const reread = (view: ReturnType<typeof setup>["view"]) =>
    act(() => view.queryClient.invalidateQueries({ queryKey: ["tables", "v1"] }));

  it("frames the zone again around a table that joins it", async () => {
    const { state, view } = setup();
    await chooseZone(/^Terraza/);
    state.tables = [...state.tables, table("t3", "Patio 3", "Terraza", 200, 400)];
    await reread(view);
    expect(await screen.findByRole("group", { name: "Patio 3" })).toBeInTheDocument();
    expect(200 + parseFloat(corner()[0]!)).toBeGreaterThanOrEqual(0);
    expect(await zoneButton(/^Terraza/)).toHaveTextContent("Terraza 3");
  });

  it("drops a table that moves to another zone", async () => {
    const { state, view } = setup();
    await chooseZone(/^Terraza/);
    state.tables = state.tables.map((t) => (t.id === "t2" ? { ...t, zone: "Sala" } : t));
    await reread(view);
    await waitFor(() => expect(screen.queryByRole("group", { name: "Patio 2" })).not.toBeInTheDocument());
    expect(await zoneButton(/^Terraza/)).toHaveAttribute("aria-pressed", "true");
  });

  it("goes back to all when the zone is left without tables, and forgets it", async () => {
    const { state, view } = setup();
    await chooseZone(/^Terraza/);
    state.tables = state.tables.map((t) => (t.zone === "Terraza" ? { ...t, zone: "Sala" } : t));
    await reread(view);
    expect(await zoneButton(/^All/)).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(window.location.search).not.toContain("editZone"));
    expect(onPlan()).toHaveLength(8);
  });
});

describe("moving what somebody else has deleted", () => {
  it.each([
    ["table", "Patio 1", "This table no longer exists. It may have been deleted from somewhere else."],
    ["element", "Hedge", "This item no longer exists. It may have been deleted from somewhere else."],
  ])("says so and takes the %s off the plan", async (_, name, message) => {
    const { state } = setup();
    await screen.findByRole("group", { name });
    state.tables = state.tables.filter((t) => t.name !== name);
    state.items = state.items.filter((i) => i.label !== name);
    drag(name, 40, 24);
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("group", { name })).not.toBeInTheDocument());
    expect(screen.getByRole("group", { name: "Patio 2" })).toBeInTheDocument();
  });
});

describe("a change to the plan that is not saved", () => {
  const engine = () => ({ status: 500, body: { code: "transient" } });
  const proxy = () => ({ status: 502 });
  const offline = () => {
    throw new TypeError("Failed to fetch");
  };

  it.each([
    ["the engine fails", "en", engine, "Something went wrong on our side. Try again in a moment."],
    ["the proxy answers", "en", proxy, "Could not save the change to the floor plan."],
    ["there is no network", "es", offline, "No se pudo guardar el cambio en el plano."],
  ] as const)("is said when %s, for a table and for an element", async (_, locale, answer, message) => {
    useUiStore.setState({ locale });
    setup({ routes: { [`PATCH ${TABLES_PATH}/t1`]: answer, [`PATCH ${ITEMS_PATH}/hedge`]: answer } });
    await screen.findByRole("group", { name: "Patio 1" });
    for (const name of ["Patio 1", "Hedge"]) {
      drag(name, 40, 24);
      expect(await screen.findByText(message)).toBeInTheDocument();
      act(() => void toast.dismiss());
      await waitFor(() => expect(screen.queryByText(message)).not.toBeInTheDocument());
    }
  });
});
