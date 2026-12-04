import { currentLocale } from "@/i18n";
import { tableBounds, type CanvasItem, type CanvasTable } from "./floor-canvas";
import { EDGE, itemBounds, union, type Box } from "./floor-frame";
import { SNAP } from "./floor-keys";

/** The tables of one zone. `zone` is "" for the tables that have none. */
export interface ZoneGroup<T> {
  zone: string;
  tables: T[];
}

/** One group per zone, by name, with the tables that have no zone last. */
export function zoneGroups<T extends { zone: string }>(tables: T[]): ZoneGroup<T>[] { // i18n-ok
  const byZone = new Map<string, T[]>();
  for (const table of tables) byZone.set(table.zone, [...(byZone.get(table.zone) ?? []), table]);
  const collator = new Intl.Collator(currentLocale(), { numeric: true });
  return [...byZone]
    .map(([zone, list]) => ({ zone, tables: list }))
    .sort((a, b) => Number(a.zone === "") - Number(b.zone === "") || collator.compare(a.zone, b.zone));
}

// How far around the tables of a zone an element of the room still belongs to the picture: one table's width.
const REACH = 80;

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * The part of the plan that shows `tables`: what to draw, and the frame to draw it in.
 *
 * Elements of the room have no zone, so place decides. One that comes within a table's width of the zone is drawn.
 * One whose middle is that close belongs to the picture (`held`), which grows to hold all of it. Any other, such as a
 * long wall that runs on into the next room, is cut off at the edge so that it cannot stretch the picture back to the
 * whole plan.
 */
export function frameZone<T extends CanvasTable, I extends CanvasItem>(tables: T[], items: I[]) {
  const seats = union(tables.map(tableBounds));
  const reach = { left: seats.left - REACH, top: seats.top - REACH, right: seats.right + REACH, bottom: seats.bottom + REACH };
  const near = items.filter((item) => overlaps(itemBounds(item), reach));
  const held = near.filter((item) => {
    const b = itemBounds(item);
    const x = (b.left + b.right) / 2;
    const y = (b.top + b.bottom) / 2;
    return x >= reach.left && x <= reach.right && y >= reach.top && y <= reach.bottom;
  });
  const content = union([seats, ...held.map(itemBounds)]);
  const left = -Math.round(EDGE - content.left);
  const top = -Math.round(EDGE - content.top);
  return {
    tables,
    items: near,
    held: held.map((item) => item.id),
    content,
    frame: { left, top, right: Math.ceil(content.right + EDGE), bottom: Math.ceil(content.bottom + EDGE) },
  };
}

// What the handles of a neighbour need so that a new element is not born under them.
const CLEAR = 16;

/**
 * Where an element added while a zone is on screen goes: just under its tables, beside them, or anywhere else close
 * enough to belong to the zone's picture, so it appears in it, now and the next time. `all` are the tables of every
 * zone: one that is not on screen must not end up covering the new element. Other elements are kept clear of while
 * there is such a place.
 */
export function spotInZone(
  zone: CanvasTable[],
  all: CanvasTable[],
  items: { posX: number; posY: number; width: number; height: number; rotation?: number }[],
  size: { width: number; height: number },
): { posX: number; posY: number } {
  const seats = union(zone.map(tableBounds));
  const tables = all.map(tableBounds);
  const elements = items.map(itemBounds).map((b) => ({ left: b.left - CLEAR, top: b.top - CLEAR, right: b.right + CLEAR, bottom: b.bottom + CLEAR }));
  const up = (v: number) => Math.max(0, Math.ceil(v / SNAP) * SNAP);
  const left = Math.max(0, Math.round(seats.left / SNAP) * SNAP);
  const under = up(seats.bottom + SNAP);
  const places = [
    { x: left, y: under },
    { x: up(seats.right + SNAP), y: up(seats.top) },
    { x: up(seats.left - REACH - size.width / 2), y: up(seats.top - REACH - size.height / 2) },
  ];
  for (const taken of [[...tables, ...elements], tables]) {
    for (const from of places) {
      for (let y = from.y; y + size.height / 2 <= seats.bottom + REACH; y += SNAP) {
        for (let x = from.x; x + size.width / 2 <= seats.right + REACH; x += SNAP) {
          const box = { left: x, top: y, right: x + size.width, bottom: y + size.height };
          if (!taken.some((b) => overlaps(b, box))) return { posX: x, posY: y };
        }
      }
    }
  }
  return { posX: left, posY: under };
}
