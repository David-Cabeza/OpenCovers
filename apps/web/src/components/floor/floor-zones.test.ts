import { describe, expect, it } from "vitest";
import { tableBounds } from "./floor-canvas";
import { frameZone, zoneGroups } from "./floor-zones";

const table = (id: string, zone: string, posX: number, posY: number, extra: { shape?: string; seats?: number } = {}) => ({
  id,
  name: id,
  zone,
  seats: 2,
  shape: "square",
  posX,
  posY,
  ...extra,
});

const item = (id: string, posX: number, posY: number, width: number, height: number, rotation = 0) => ({
  id,
  type: "bar",
  label: id,
  posX,
  posY,
  width,
  height,
  rotation,
});

describe("zoneGroups", () => {
  it("orders zones by name, numbers by value, with the tables that have none last", () => {
    const tables = ["", "Salón 10", "Terraza", "Salón 2", ""].map((zone, i) => table(`t${i}`, zone, 0, 0));
    expect(zoneGroups(tables).map((g) => [g.zone, g.tables.length])).toEqual([
      ["Salón 2", 1],
      ["Salón 10", 1],
      ["Terraza", 1],
      ["", 2],
    ]);
  });
});

describe("frameZone", () => {
  const zone = [table("a", "Terraza", 700, 400), table("b", "Terraza", 840, 540)];

  it("moves the zone to the top left corner, keeping how its tables stand to each other, without touching the input", () => {
    const framed = frameZone(zone, []);
    const [a, b] = framed.tables;
    expect(a!.posX).toBeLessThan(60);
    expect(a!.posY).toBeLessThan(60);
    expect([b!.posX - a!.posX, b!.posY - a!.posY]).toEqual([140, 140]);
    expect(framed.size.width).toBeLessThan(300);
    expect(zone[0]).toMatchObject({ posX: 700, posY: 400 });
  });

  it("holds every table whole, a long one that reaches past its square included", () => {
    const long = [table("l", "Sala", 600, 300, { shape: "long", seats: 20 })];
    const framed = frameZone(long, []);
    const box = tableBounds(framed.tables[0]!);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(framed.size.width);
    expect(framed.size.width).toBeGreaterThan(220);
  });

  it("draws the room elements beside the zone, whole when they are mostly there, and leaves out the far ones", () => {
    const framed = frameZone(zone, [item("beside", 700, 640, 120, 40), item("far", 0, 0, 100, 40)]);
    expect(framed.items.map((i) => i.id)).toEqual(["beside"]);
    expect(framed.items[0]!.posY + 40).toBeLessThanOrEqual(framed.size.height);
    // Moved with the tables.
    expect(framed.items[0]!.posY - framed.tables[0]!.posY).toBe(240);
  });

  it("does not let a long wall that runs into the next room widen the picture", () => {
    const alone = frameZone(zone, []);
    const framed = frameZone(zone, [item("wall", 0, 380, 900, 16)]);
    expect(framed.items).toHaveLength(1);
    expect(framed.size.width).toBe(alone.size.width);
    expect(framed.items[0]!.posX).toBeLessThan(0);
  });

  it("judges a turned element by the room it takes once turned", () => {
    // 16 wide and 600 tall once turned, well left of the zone; unturned it would reach it.
    const framed = frameZone(zone, [item("turned", 200, 400, 600, 16, 90)]);
    expect(framed.items).toEqual([]);
  });
});
