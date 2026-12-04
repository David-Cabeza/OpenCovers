import { currentLocale } from "@/i18n";
import { tableBounds, type Box, type CanvasItem, type CanvasTable } from "./floor-canvas";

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
// Room left around the framed plan, as the whole plan leaves at its right and bottom edges.
const EDGE = 24;

const union = (boxes: Box[]): Box => ({
  left: Math.min(...boxes.map((b) => b.left)),
  top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)),
  bottom: Math.max(...boxes.map((b) => b.bottom)),
});

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function itemBounds(item: CanvasItem): Box {
  const turned = (item.rotation ?? 0) % 180 !== 0;
  const w = turned ? item.height : item.width;
  const h = turned ? item.width : item.height;
  const x = item.posX + item.width / 2;
  const y = item.posY + item.height / 2;
  return { left: x - w / 2, top: y - h / 2, right: x + w / 2, bottom: y + h / 2 };
}

/**
 * The part of the plan that shows `tables`, moved to the top left corner. It returns copies: nothing here is saved.
 *
 * Elements of the room have no zone, so place decides. One that comes within a table's width of the zone is drawn.
 * One whose middle is that close belongs to the picture, which grows to hold all of it. Any other, such as a long wall
 * that runs on into the next room, is cut off at the edge so that it cannot stretch the picture back to the whole plan.
 */
export function frameZone<T extends CanvasTable>(tables: T[], items: CanvasItem[]) {
  const seats = union(tables.map(tableBounds));
  const reach = { left: seats.left - REACH, top: seats.top - REACH, right: seats.right + REACH, bottom: seats.bottom + REACH };
  const near = items.filter((item) => overlaps(itemBounds(item), reach));
  const inside = near.map(itemBounds).filter((b) => {
    const x = (b.left + b.right) / 2;
    const y = (b.top + b.bottom) / 2;
    return x >= reach.left && x <= reach.right && y >= reach.top && y <= reach.bottom;
  });
  const frame = union([seats, ...inside]);
  const dx = Math.round(EDGE - frame.left);
  const dy = Math.round(EDGE - frame.top);
  const move = <P extends { posX: number; posY: number }>(p: P): P => ({ ...p, posX: p.posX + dx, posY: p.posY + dy });
  return {
    tables: tables.map(move),
    items: near.map(move),
    size: { width: Math.ceil(frame.right + dx + EDGE), height: Math.ceil(frame.bottom + dy + EDGE) },
  };
}
