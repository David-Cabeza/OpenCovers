import { describe, expect, it } from "vitest";
import { tableBounds } from "./floor-canvas";
import { frameZone, spotInZone, zoneGroups } from "./floor-zones";
import { FLOOR_ITEM_TYPES } from "@/lib/floor-item-types";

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

  it("frames the zone from just beyond its top left corner, and leaves every position as saved", () => {
    const { frame, tables } = frameZone(zone, []);
    expect(tables).toEqual(zone);
    expect(700 - frame.left).toBeLessThan(60);
    expect(400 - frame.top).toBeLessThan(60);
    expect(frame.right - frame.left).toBeLessThan(300);
  });

  it("holds every table whole, a long one that reaches past its square included", () => {
    const long = [table("l", "Sala", 600, 300, { shape: "long", seats: 20 })];
    const { frame } = frameZone(long, []);
    const box = tableBounds(long[0]!);
    expect(box.left).toBeGreaterThanOrEqual(frame.left);
    expect(box.right).toBeLessThanOrEqual(frame.right);
    expect(frame.right - frame.left).toBeGreaterThan(220);
  });

  it("draws the room elements beside the zone, whole when they are mostly there, and leaves out the far ones", () => {
    const framed = frameZone(zone, [item("beside", 700, 640, 120, 40), item("far", 0, 0, 100, 40)]);
    expect(framed.items.map((i) => i.id)).toEqual(["beside"]);
    expect(framed.held).toEqual(["beside"]);
    expect(framed.frame.bottom).toBeGreaterThanOrEqual(680);
  });

  it("does not let a long wall that runs into the next room widen the picture", () => {
    const alone = frameZone(zone, []);
    const framed = frameZone(zone, [item("wall", 0, 380, 900, 16)]);
    expect(framed.items).toHaveLength(1);
    expect(framed.held).toEqual([]);
    expect(framed.frame).toEqual(alone.frame);
  });

  it("judges a turned element by the room it takes once turned", () => {
    // 16 wide and 600 tall once turned, well left of the zone; unturned it would reach it.
    const framed = frameZone(zone, [item("turned", 200, 400, 600, 16, 90)]);
    expect(framed.items).toEqual([]);
  });
});

describe("spotInZone", () => {
  const zones = [
    [table("a", "Terraza", 700, 400)],
    [table("l", "Sala", 0, 0, { shape: "long", seats: 20 })],
    [table("b", "Sala", 700, 400), table("c", "Sala", 960, 640)],
  ];

  it.each(Object.entries(FLOOR_ITEM_TYPES))("puts a new %s in the zone's picture, beside the tables", (type, cfg) => {
    for (const zone of zones) {
      const spot = spotInZone(zone, zone, [], cfg);
      const added = { id: "new", type, label: type, width: cfg.width, height: cfg.height, ...spot };
      expect(frameZone(zone, [added]).held).toEqual(["new"]);
      expect(Math.min(spot.posX, spot.posY)).toBeGreaterThanOrEqual(0);
      expect(spot.posY).toBeGreaterThanOrEqual(Math.max(...zone.map((t) => tableBounds(t).bottom)));
    }
  });

  it("keeps clear of what is already under the tables, and still belongs to the zone", () => {
    const zone = zones[2]!;
    const bar = item("bar", 696, spotInZone(zone, zone, [], { width: 200, height: 44 }).posY, 200, 44);
    const plant = { width: 28, height: 28 };
    const spot = spotInZone(zone, zone, [bar], plant);
    const apart = spot.posX >= bar.posX + bar.width || spot.posY >= bar.posY + bar.height || spot.posX + 28 <= bar.posX;
    expect(apart).toBe(true);
    expect(frameZone(zone, [{ ...item("new", spot.posX, spot.posY, 28, 28) }]).held).toEqual(["new"]);
  });

  it("goes under the tables anyway when there is no free place", () => {
    const zone = zones[0]!;
    const everywhere = item("rug", 0, 0, 2000, 2000);
    const size = { width: 28, height: 28 };
    expect(spotInZone(zone, zone, [everywhere], size)).toEqual(spotInZone(zone, zone, [], size));
  });
});
