import { useEffect, useRef, useState } from "react";
import { FloorCanvas, type CanvasItem, type CanvasTable } from "@/components/floor/floor-canvas";
import { roomAround } from "@/components/floor/floor-frame";
import { frameZone } from "@/components/floor/floor-zones";
import { useT } from "@/i18n";

type EditHandlers = Pick<React.ComponentProps<typeof FloorCanvas>, "onTableUpdate" | "onItemUpdate" | "onDeleteItem">;

/**
 * One zone of the plan, being edited. Which elements of the room are in it is settled when it opens: one that is then
 * dragged away from the tables stays, and only an element added meanwhile joins. Nothing pops in or out under an edit.
 * Mount it anew for another zone, or other tables.
 */
export function ZonePlan({ tables, items, ...handlers }: { tables: CanvasTable[]; items: CanvasItem[] } & EditHandlers) {
  const t = useT();
  const plan = frameZone(tables, items);
  const held = new Set(plan.held);
  const [opening] = useState(() => ({ frame: roomAround(plan.content), near: new Set(plan.items.map((i) => i.id)) }));
  const [seen, setSeen] = useState(() => ({ all: new Set(items.map((i) => i.id)), mine: held }));
  const added = items.filter((i) => !seen.all.has(i.id));
  if (added.length > 0) {
    setSeen({
      all: new Set([...seen.all, ...added.map((i) => i.id)]),
      mine: new Set([...seen.mine, ...added.filter((i) => held.has(i.id)).map((i) => i.id)]),
    });
  }

  const drawn = items
    .filter((i) => seen.mine.has(i.id) || opening.near.has(i.id))
    .map((i) => (seen.mine.has(i.id) ? i : { ...i, backdrop: true }));
  const away = items.filter((i) => seen.mine.has(i.id) && !held.has(i.id));
  const elsewhere = items.filter((i) => !seen.mine.has(i.id)).length;

  // An added element is brought on screen, which on a narrow one may be scrolled elsewhere.
  const ref = useRef<HTMLDivElement>(null);
  const known = useRef(seen.mine);
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    const fresh = [...seen.mine].find((id) => !known.current.has(id));
    known.current = seen.mine;
    if (fresh) ref.current?.querySelector(`[data-item-id="${CSS.escape(fresh)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [seen]);

  return (
    <div ref={ref} className="space-y-2">
      <FloorCanvas tables={tables} items={drawn} frame={opening.frame} mode="edit" {...handlers} />
      <div role="status" className="text-sm">
        {away.length > 0 && t("setup.floor.zoneAway", { names: away.map((i) => i.label || i.type).join(", ") })}
      </div>
      {elsewhere > 0 && <p className="text-sm text-muted-foreground">{t("setup.floor.zoneElsewhere", { count: elsewhere })}</p>}
    </div>
  );
}
