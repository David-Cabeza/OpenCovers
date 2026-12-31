import { useEffect, useId, useRef, useState } from "react";
import { MaximizeIcon, MinimizeIcon, RotateCwIcon, TriangleAlertIcon, UtensilsIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import type { Reservation } from "@/lib/api";
import { useT } from "@/i18n";
import { isAllergyRisk, type Dietary } from "@/lib/dietary";
import { FloorTableCard } from "./floor-table-card";
import { FloorItemShape } from "./floor-item-shape";
import { guestsText } from "./guests-text";
import { useFloorSkinGate } from "./skin-gate";
import { FLOOR_SKINS } from "./skins";
import { arrowMove, SNAP } from "./floor-keys";
import { dragFloor, holding, itemBounds, union, widened, type Box, type Placed, type Sides } from "./floor-frame";
import { fitTableLabel, fitUnder, isShallow, TEXT_PX } from "./table-label";

export interface CanvasTable {
  id: string;
  name: string;
  seats: number;
  posX: number;
  posY: number;
  shape?: string;
  rotation?: number;
  occupied?: boolean;
  reservationId?: string;
  partySize?: number;
  guestName?: string;
  dietary?: Dietary;
  overdueMinutes?: number | null;
  /** The next booking of a table, drawn in place of its seats while it is free. `soon` marks the table. */
  next?: { time: string; guestName?: string; soon: boolean };
  /** The booking a finger can drag off this table. */
  dragId?: string;
}

export interface CanvasItem {
  id: string;
  type: string;
  label: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
  rotation?: number;
  /** Drawn in the editor as surroundings, to be edited somewhere else. */
  backdrop?: boolean;
}

const NODE = 80;
const MARGIN = 24;
const MIN_HEIGHT = 480;
// A framed part of the plan is as tall as what it holds, with room for at least a couple of rows.
const MIN_FRAMED_HEIGHT = 240;
// A plan that needs less shrinking than this to fit the screen is shrunk by default (a tablet). Below it the names
// would be too small to read, so the plan opens at its real size and scrolls sideways (a phone).
const FINGER_FIT_MIN = 0.8;
const AUTO_FIT_MIN = 0.7;

// Edit handles are 20 px discs. Their tap area grows to 44 px, mostly outwards, so it takes little from the table or
// element underneath and the areas of two handles on a 40 px element meet without overlapping.
const HANDLE =
  "absolute -top-2 flex size-5 items-center justify-center rounded-full border border-foreground/40 bg-card text-[10px] text-foreground shadow-sm before:absolute before:-top-4 before:-bottom-[10px] before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const HANDLE_LEFT = "-left-2 z-10 before:-left-4 before:-right-[10px] hover:bg-accent";
// Keyboard focus ring of a table or element in the editor: the opaque ring of the view-mode table.
const FOCUS_RING =
  "focus-visible:ring-[3px] focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const HANDLE_RIGHT = "-right-2 before:-left-[10px] before:-right-4 hover:bg-destructive hover:text-white";

// Faint grain lines for wooden table tops, drawn with the theme's wood edge colour.
const WOOD_GRAIN =
  "repeating-linear-gradient(90deg, transparent 0 6px, color-mix(in oklab, var(--wood-edge) 25%, transparent) 6px 7px)";

const snap = (v: number) => Math.round(v / SNAP) * SNAP;

// Older data and the demo template say "rect" for a rectangular table.
const shapeOf = (shape: string | undefined) => (shape === "rect" ? "rectangle" : (shape ?? "round"));

/** Draws what is inside from `frame`'s corner. Positions stay the plan's own. */
function FromCorner({ frame, children }: { frame?: Box; children: React.ReactNode }) {
  return (
    <div className="absolute" style={{ left: frame ? -frame.left : 0, top: frame ? -frame.top : 0 }}>
      {children}
    </div>
  );
}

/** Cuts the room's elements at the edge of a framed zone, also where the canvas is stretched wider than it. */
function ClipTo({ size, children }: { size?: { width: number; height: number }; children: React.ReactNode }) {
  if (!size) return children;
  return (
    <div data-testid="floor-items-clip" className="absolute left-0 top-0 overflow-hidden" style={size}>
      {children}
    </div>
  );
}

function tableSize(shape: string | undefined, seats: number): { w: number; h: number } {
  if (shape === "rectangle") return { w: 64, h: 46 };
  if (shape === "square") return { w: 52, h: 52 };
  // A long (banquet) table gets about 20 px per chair along each side.
  if (shape === "long") return { w: Math.min(Math.max(Math.ceil(seats / 2) * 20 + 14, 110), 220), h: 36 };
  if (shape === "oval") return { w: Math.min(56 + seats * 4, 96), h: 44 };
  const d = Math.min(46 + seats * 3, 60);
  return { w: d, h: d };
}

const CHAIR_GAP = 8;
// From a chair's position to its farthest corner.
const CHAIR_REACH = 12;

/** What a table takes on the plan, chairs included. A long one reaches past the square its position names. */
export function tableBounds(t: CanvasTable): Box {
  const size = tableSize(shapeOf(t.shape), t.seats);
  const turn = ((t.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(turn));
  const sin = Math.abs(Math.sin(turn));
  const halfW = size.w / 2 + CHAIR_GAP + CHAIR_REACH;
  const halfH = size.h / 2 + CHAIR_GAP + CHAIR_REACH;
  const x = Math.max(NODE / 2, halfW * cos + halfH * sin);
  const y = Math.max(NODE / 2, halfW * sin + halfH * cos);
  return { left: t.posX + NODE / 2 - x, top: t.posY + NODE / 2 - y, right: t.posX + NODE / 2 + x, bottom: t.posY + NODE / 2 + y };
}

function chairPositions(
  shape: string | undefined,
  seats: number,
  size: { w: number; h: number },
): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  if (shape === "rectangle" || shape === "long") {
    const perSide = Math.ceil(seats / 2);
    const span = size.w - 14;
    for (let i = 0; i < seats; i++) {
      if (i < perSide) {
        pts.push({ x: -span / 2 + ((i + 0.5) / perSide) * span, y: -(size.h / 2 + CHAIR_GAP) });
      } else {
        pts.push({ x: span / 2 - ((i - perSide + 0.5) / perSide) * span, y: size.h / 2 + CHAIR_GAP });
      }
    }
  } else if (shape === "oval") {
    // Chairs go round the outline, a little off the ellipse so they sit beside the table edge.
    const rx = size.w / 2 + CHAIR_GAP;
    const ry = size.h / 2 + CHAIR_GAP;
    for (let i = 0; i < seats; i++) {
      const a = (i / seats) * 2 * Math.PI - Math.PI / 2;
      pts.push({ x: Math.cos(a) * rx, y: Math.sin(a) * ry });
    }
  } else if (shape === "square") {
    // Spread the chairs over the four sides (top, bottom, right, left first), centered on each side.
    const half = size.w / 2 + CHAIR_GAP;
    const span = size.w - 12;
    const order = [0, 2, 1, 3];
    for (const side of order) {
      const count = Math.floor(seats / 4) + (order.indexOf(side) < seats % 4 ? 1 : 0);
      for (let k = 0; k < count; k++) {
        const along = -span / 2 + ((k + 0.5) / count) * span;
        if (side === 0) pts.push({ x: along, y: -half });
        else if (side === 1) pts.push({ x: half, y: along });
        else if (side === 2) pts.push({ x: -along, y: half });
        else pts.push({ x: -half, y: -along });
      }
    }
  } else {
    const radius = size.w / 2 + CHAIR_GAP;
    for (let i = 0; i < seats; i++) {
      const a = (i / seats) * 2 * Math.PI - Math.PI / 2;
      pts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
    }
  }
  return pts;
}

// `last` is the latest position or size of the gesture. It is saved from here when the pointer lifts, because the
// state that draws it can still be one move behind at that moment.
type DragTarget = {
  kind: "table" | "item";
  id: string;
  offsetX: number;
  offsetY: number;
  scale: number;
  min: { x: number; y: number };
  last?: { x: number; y: number };
  /** The sides of the frame that hold the pointer back at its latest move. */
  stopped?: Sides;
};
type ResizeTarget = {
  id: string;
  startX: number;
  startY: number;
  startW: number;
  startH: number;
  scale: number;
  last?: { w: number; h: number };
};

export function FloorCanvas({
  tables,
  items = [],
  frame,
  tableNames: names,
  mode,
  venueId,
  onSeat,
  onMove,
  onMoveRequest,
  onDietaryRequest,
  onTableUpdate,
  onItemUpdate,
  onDeleteItem,
  onSelect,
  selected,
  onHover,
  fitHeight,
}: {
  tables: CanvasTable[];
  items?: CanvasItem[];
  /**
   * Set when `tables` and `items` are one part of the plan: the part to show. Viewing, it is exactly what is shown.
   * Editing, it is where the picture starts: it then only grows, so that nothing edited leaves it.
   */
  frame?: Box;
  /** Names by id of tables a booking may hold that are not drawn here. */
  tableNames?: Record<string, string>;
  mode: "view" | "edit";
  /** Enables the reservation card on occupied tables (view mode only). */
  venueId?: string;
  onSeat?: (tableId: string) => void;
  onMove?: (reservationId: string, targetTableId: string) => void;
  /** Called from "Move to…" in a seated table's card, for moving it without dragging. */
  onMoveRequest?: (tableId: string) => void;
  /** Called from a seated table's card to write that booking's allergies and diets. */
  onDietaryRequest?: (reservation: Reservation) => void;
  onTableUpdate?: (tableId: string, layout: { x?: number; y?: number; rotation?: number }) => void;
  onItemUpdate?: (
    itemId: string,
    layout: { x?: number; y?: number; rotation?: number; width?: number; height?: number },
  ) => void;
  onDeleteItem?: (itemId: string) => void;
  /** View mode: every table is a button that calls this, in place of its card, dragging and seating. */
  onSelect?: (tableId: string) => void;
  /** The tables drawn as picked. */
  selected?: ReadonlySet<string>;
  /** With `onSelect`: the table under the mouse, or null. */
  onHover?: (tableId: string | null) => void;
  /** Shrinks the whole plan to this height too, so it is seen without scrolling. */
  fitHeight?: number;
}) {
  const tr = useT();
  const keysHintId = useId();
  const skin = FLOOR_SKINS[useFloorSkinGate().skin];
  const canvasRef = useRef<HTMLDivElement>(null);
  const [posOverrides, setPosOverrides] = useState<Record<string, { x: number; y: number }>>({});
  const [sizeOverrides, setSizeOverrides] = useState<Record<string, { w: number; h: number }>>({});
  const [turns, setTurns] = useState<Record<string, number>>({});
  // The object whose last drag the frame cut short, and on which sides.
  const [stopped, setStopped] = useState<(Sides & { key: string }) | null>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const resizeRef = useRef<ResizeTarget | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  const [zoomChoice, setZoomChoice] = useState<"fit" | "actual" | null>(null);
  // While something is dragged or resized the scale stays put, so the plan does not shrink or grow under the finger.
  const [heldScale, setHeldScale] = useState<number | null>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const [announcement, setAnnouncement] = useState("");
  // The frame of an edit so far, and how wide it was when it opened.
  const [kept, setKept] = useState<{ box: Box; openedWidth: number }>();

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setFrameWidth(frame.clientWidth));
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  function updateMore() {
    const frame = frameRef.current;
    if (!frame) return;
    const left = frame.scrollLeft > 1;
    const right = frame.scrollLeft + frame.clientWidth < frame.scrollWidth - 1;
    setMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }

  const posOf = (kind: "table" | "item", id: string, x: number, y: number) =>
    posOverrides[`${kind}:${id}`] ?? { x, y };
  const sizeOf = (id: string, w: number, h: number) => sizeOverrides[id] ?? { w, h };
  const turnOf = (kind: "table" | "item", id: string, rotation = 0) => turns[`${kind}:${id}`] ?? rotation;

  function placedTable(t: CanvasTable): Placed {
    const { x, y } = posOf("table", t.id, t.posX, t.posY);
    return { x, y, box: tableBounds({ ...t, posX: x, posY: y, rotation: turnOf("table", t.id, t.rotation) }) };
  }
  function placedItem(item: CanvasItem): Placed {
    const { x, y } = posOf("item", item.id, item.posX, item.posY);
    const { w, h } = sizeOf(item.id, item.width, item.height);
    const turned = itemBounds({ ...item, posX: x, posY: y, width: w, height: h, rotation: turnOf("item", item.id, item.rotation) });
    // The element's own box carries its handles, and the shape drawn in it can be turned past it.
    return { x, y, box: union([turned, { left: x, top: y, right: x + w, bottom: y + h }]) };
  }
  const placed = [...tables.map(placedTable), ...items.filter((i) => !i.backdrop).map(placedItem)];

  let shown = frame;
  if (mode === "edit" && frame) {
    shown = holding(kept?.box ?? frame, placed.map((o) => o.box));
    // During a gesture the corner stays put: moving it would slide the plan under the pointer.
    if (heldScale !== null && kept) shown = { ...shown, left: kept.box.left, top: kept.box.top };
    const box = shown;
    if (!kept || (["left", "top", "right", "bottom"] as const).some((k) => box[k] !== kept.box[k])) {
      setKept({ box, openedWidth: kept?.openedWidth ?? box.right - box.left });
    }
  }

  // The offsets are measured from the canvas, not from the frame's corner, which cancels out between the press and the
  // moves: a drag of N plan pixels adds N to the saved position, framed or not.
  function startDrag(e: React.PointerEvent, kind: "table" | "item", id: string, at: Placed) {
    if (mode !== "edit") return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = {
      kind,
      id,
      offsetX: (e.clientX - rect.left) / scale - at.x,
      offsetY: (e.clientY - rect.top) / scale - at.y,
      scale,
      min: dragFloor(shown, at),
    };
    setHeldScale(scale);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const to = { x: snap((e.clientX - rect.left) / drag.scale - drag.offsetX), y: snap((e.clientY - rect.top) / drag.scale - drag.offsetY) };
    const x = Math.max(drag.min.x, to.x);
    const y = Math.max(drag.min.y, to.y);
    drag.last = { x, y };
    // At the plan's own corner there is no more room to offer.
    drag.stopped = { left: drag.min.x > 0 && to.x < drag.min.x, top: drag.min.y > 0 && to.y < drag.min.y };
    setPosOverrides((prev) => ({ ...prev, [`${drag.kind}:${drag.id}`]: { x, y } }));
  }

  function onPointerUp() {
    const drag = dragRef.current;
    if (!drag) return;
    const pos = drag.last;
    if (pos) {
      if (drag.kind === "table") onTableUpdate?.(drag.id, { x: pos.x, y: pos.y });
      else onItemUpdate?.(drag.id, { x: pos.x, y: pos.y });
      const sides = drag.stopped;
      setStopped(sides && (sides.left || sides.top) ? { ...sides, key: `${drag.kind}:${drag.id}` } : null);
    }
    dragRef.current = null;
    setHeldScale(null);
  }

  // Arrow keys move the focused object one grid step (Shift: four) and save it the way the end of a drag does.
  function onObjectKeyDown(e: React.KeyboardEvent, kind: "table" | "item", id: string, name: string, x: number, y: number) {
    if (mode !== "edit" || e.target !== e.currentTarget) return;
    const to = arrowMove(e.key, e.shiftKey, x, y);
    if (!to) return;
    e.preventDefault();
    // The arrows take the frame with them, so nothing ends here.
    setStopped(null);
    setPosOverrides((prev) => ({ ...prev, [`${kind}:${id}`]: to }));
    if (kind === "table") onTableUpdate?.(id, { x: to.x, y: to.y });
    else onItemUpdate?.(id, { x: to.x, y: to.y });
    setAnnouncement(tr("floor.edit.moved", { name, x: to.x, y: to.y }));
  }

  function startResize(e: React.PointerEvent, item: CanvasItem, size: { w: number; h: number }) {
    if (mode !== "edit") return;
    // The handle sits inside the element, which would otherwise take the same press as the start of a drag.
    e.stopPropagation();
    resizeRef.current = {
      id: item.id,
      startX: e.clientX,
      startY: e.clientY,
      startW: size.w,
      startH: size.h,
      scale,
    };
    setHeldScale(scale);
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onResizeMove(e: React.PointerEvent) {
    const r = resizeRef.current;
    if (!r) return;
    const w = Math.max(SNAP, snap(r.startW + (e.clientX - r.startX) / r.scale));
    const h = Math.max(SNAP, snap(r.startH + (e.clientY - r.startY) / r.scale));
    r.last = { w, h };
    setSizeOverrides((prev) => ({ ...prev, [r.id]: { w, h } }));
  }

  function onResizeUp() {
    const r = resizeRef.current;
    if (!r) return;
    const size = r.last;
    if (size) onItemUpdate?.(r.id, { width: size.w, height: size.h });
    resizeRef.current = null;
    setHeldScale(null);
  }

  function rotate(itemId: string, rotation: number, kind: "table" | "item") {
    const next = (rotation + 90) % 360;
    setTurns((prev) => ({ ...prev, [`${kind}:${itemId}`]: next }));
    if (kind === "table") onTableUpdate?.(itemId, { rotation: next });
    else onItemUpdate?.(itemId, { rotation: next });
  }

  function giveMoreRoom() {
    if (!stopped || !kept) return;
    setKept({ ...kept, box: widened(kept.box, stopped) });
    // The button leaves with the click, so the focus goes to what was being moved.
    canvasRef.current?.querySelector<HTMLElement>(`[data-object="${CSS.escape(stopped.key)}"]`)?.focus();
    setStopped(null);
  }

  // The plan uses absolute pixel positions. When it is wider than the screen it is either shrunk to fit or shown at
  // its real size and scrolled sideways; the bar under it says which and switches between the two.
  const tableNames = names ?? Object.fromEntries(tables.map((t) => [t.id, t.name]));
  const extentX = Math.max(
    ...tables.map((t) => posOf("table", t.id, t.posX, t.posY).x + NODE),
    ...items.map((i) => posOf("item", i.id, i.posX, i.posY).x + sizeOf(i.id, i.width, i.height).w),
    0,
  );
  // The frame does not scroll down, so what is turned or has chairs past the margin makes the canvas taller.
  const extentY = Math.max(
    ...tables.map((t) => Math.max(posOf("table", t.id, t.posX, t.posY).y + NODE, placedTable(t).box.bottom - MARGIN)),
    ...items.map((i) => {
      const bottom = posOf("item", i.id, i.posX, i.posY).y + sizeOf(i.id, i.width, i.height).h;
      return Math.max(bottom, placedItem(i).box.bottom - MARGIN);
    }),
    0,
  );
  const naturalWidth = shown ? shown.right - shown.left : extentX + MARGIN;
  const naturalHeight = shown
    ? Math.max(MIN_FRAMED_HEIGHT, shown.bottom - shown.top)
    : Math.max(MIN_HEIGHT, Math.ceil(extentY) + MARGIN);
  // A picture that grows while it is edited keeps the zoom it opened with, and scrolls to what it gained.
  const fitWidth = kept?.openedWidth ?? naturalWidth;
  const widthRatio = frameWidth > 0 && fitWidth > frameWidth ? frameWidth / fitWidth : 1;
  // Given a height, the whole plan is shown by default, down to where a finger can still hit a table.
  const ratio = fitHeight
    ? Math.max(FINGER_FIT_MIN, Math.min(widthRatio, fitHeight / naturalHeight, 1))
    : widthRatio;
  const fit = Math.floor(ratio * 1000) / 1000;
  const zoom = zoomChoice ?? (fitHeight || fit >= AUTO_FIT_MIN ? "fit" : "actual");
  const scale = heldScale ?? (zoom === "fit" ? fit : 1);
  const scaled = scale < 1;
  const allShown = frameWidth === 0 || naturalWidth * scale <= frameWidth + 1;
  // The handles keep their size on screen when the plan is shrunk, so their tap area stays 44 px.
  const handleStyle = scaled ? { scale: 1 / scale } : undefined;
  // Table text is drawn at 11 px, scaled plan or not; the plan geometry does not change.
  const textStyle = { fontSize: TEXT_PX / scale };
  const middleOf = (t: CanvasTable) => ({ x: t.posX + NODE / 2 - (shown?.left ?? 0), y: t.posY + NODE / 2 });

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(updateMore, [frameWidth, naturalWidth, scale]);

  return (
    <div className="overflow-hidden rounded-xl border bg-floor">
      {mode === "edit" && (
        <>
          <p id={keysHintId} className="sr-only">
            {tr("floor.edit.keysHint")}
          </p>
          <div role="status" aria-live="polite" className="sr-only">
            {announcement}
          </div>
        </>
      )}
      <div className="relative">
      {/* Sideways only. The canvas is as tall as its content, and the tap area of a handle on its last row reaches a
          pixel past it, which would otherwise be enough for a vertical scrollbar. */}
      <div ref={frameRef} data-testid="floor-frame" className="overflow-x-auto overflow-y-hidden overscroll-x-contain" onScroll={updateMore}>
      <div style={scaled ? { width: naturalWidth * scale, height: naturalHeight * scale, overflow: "hidden" } : undefined}>
      <div
        ref={canvasRef}
        data-testid="floor-canvas"
        className={cn("relative bg-floor", scaled ? "origin-top-left" : "w-full", frame && "overflow-hidden")}
        style={{
          ...(scaled
            ? { width: naturalWidth, height: naturalHeight, transform: `scale(${scale})` }
            : { minWidth: naturalWidth, height: naturalHeight }),
          ...skin.floor(mode),
        }}
        onDragOver={(e) => e.preventDefault()}
      >
        <ClipTo size={frame ? { width: naturalWidth, height: naturalHeight } : undefined}>
        <FromCorner frame={shown}>
        {items.map((item) => {
          const pos = posOf("item", item.id, item.posX, item.posY);
          const size = sizeOf(item.id, item.width, item.height);
          const rotation = turnOf("item", item.id, item.rotation);
          const itemName = item.label || item.type;
          const editable = mode === "edit" && !item.backdrop;
          return (
            <div
              key={item.id}
              style={{ left: pos.x, top: pos.y, width: size.w, height: size.h }}
              className={cn("absolute select-none", editable && cn("cursor-move touch-none outline-none", FOCUS_RING), item.backdrop && "pointer-events-none opacity-50")}
              data-item-id={item.id}
              data-object={`item:${item.id}`}
              role={editable ? "group" : undefined}
              tabIndex={editable ? 0 : undefined}
              aria-label={editable ? itemName : undefined}
              aria-describedby={editable ? keysHintId : undefined}
              onKeyDown={editable ? (e) => onObjectKeyDown(e, "item", item.id, itemName, pos.x, pos.y) : undefined}
              onPointerDown={editable ? (e) => startDrag(e, "item", item.id, placedItem(item)) : undefined}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <div
                className={cn("absolute inset-0", skin.itemShadow)}
                style={{ transform: `rotate(${rotation}deg)` }}
              >
                <FloorItemShape type={item.type} />
              </div>
              {editable && (
                <>
                  <button
                    type="button"
                    aria-label={tr("floor.rotateNamed", { name: itemName })}
                    style={handleStyle}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => rotate(item.id, rotation, "item")}
                    className={cn(HANDLE, HANDLE_LEFT)}
                  >
                    <RotateCwIcon className="size-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={tr("floor.deleteNamed", { name: itemName })}
                    style={handleStyle}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onDeleteItem?.(item.id)}
                    className={cn(HANDLE, HANDLE_RIGHT)}
                  >
                    ×
                  </button>
                  <div
                    title={tr("floor.resize")}
                    onPointerDown={(e) => startResize(e, item, size)}
                    onPointerMove={onResizeMove}
                    onPointerUp={onResizeUp}
                    onPointerCancel={onResizeUp}
                    className="absolute -bottom-1.5 -right-1.5 size-3.5 cursor-nwse-resize touch-none rounded-sm border border-foreground/40 bg-card shadow-sm before:absolute before:-left-1 before:-top-1 before:-bottom-5 before:-right-5 before:content-['']"
                  />
                </>
              )}
            </div>
          );
        })}
        </FromCorner>
        </ClipTo>

        <FromCorner frame={shown}>
        {tables.map((t) => {
          const pos = posOf("table", t.id, t.posX, t.posY);
          const shape = shapeOf(t.shape);
          const size = tableSize(shape, t.seats);
          const rotation = turnOf("table", t.id, t.rotation);
          const movableInView = mode === "view" && t.occupied;
          const seatable = mode === "view" && !t.occupied;
          const shallow = isShallow(shape);
          const pax = tr("floor.table.pax", { party: t.partySize ?? "?" });
          const label = fitTableLabel(
            { shape, ...size, rotation, scale },
            {
              name: t.name,
              guest: t.guestName,
              count: t.occupied ? pax : String(t.seats),
              occupied: Boolean(t.occupied),
            },
          );
          const written = label.name?.text === t.name;
          const overdue = movableInView ? t.overdueMinutes : null;
          return (
            <FloorTableCard key={t.id} venueId={venueId} table={t} tableNames={tableNames} enabled={!onSelect && Boolean(movableInView)} onMoveRequest={onMoveRequest ? () => onMoveRequest(t.id) : undefined} onDietaryRequest={onDietaryRequest}>
            <div
              data-object={`table:${t.id}`}
              data-drag-reservation={t.dragId}
              onPointerEnter={onHover ? (e) => e.pointerType === "mouse" && onHover(t.id) : undefined}
              onPointerLeave={onHover ? (e) => e.pointerType === "mouse" && onHover(null) : undefined}
              style={{ left: pos.x, top: pos.y, width: NODE, height: NODE }}
              className={cn(
                "group absolute select-none outline-none",
                mode === "edit" ? cn("cursor-move touch-none", FOCUS_RING) : movableInView ? "cursor-grab" : "cursor-pointer",
              )}
              role={onSelect || seatable || movableInView ? "button" : mode === "edit" ? "group" : undefined}
              aria-pressed={onSelect ? Boolean(selected?.has(t.id)) : undefined}
              tabIndex={onSelect || seatable || movableInView || mode === "edit" ? 0 : undefined}
              aria-describedby={mode === "edit" ? keysHintId : undefined}
              // A free table is named by its own text, so the name always contains what is drawn on it.
              // The mark's words follow the table's name, which keeps the drawn text first (WCAG 2.5.3).
              aria-label={
                seatable
                  ? undefined
                  : mode === "view"
                    ? tr("floor.table.occupiedLabel", {
                        name: t.name,
                        guest: t.guestName ? `${t.guestName} ` : "",
                        pax: tr("floor.table.pax", { party: t.partySize ?? "?" }),
                        guests: guestsText(t.partySize),
                      }) + (t.dietary ? `. ${tr(isAllergyRisk(t.dietary) ? "dietary.floor.allergy" : "dietary.floor.diet")}` : "") + (overdue == null ? "" : `. ${tr("reservation.overdue", { minutes: overdue })}`)
                    : mode === "edit"
                      ? t.name
                      : undefined
              }
              onKeyDown={
                onSelect
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect(t.id);
                      }
                    }
                  : seatable
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSeat?.(t.id);
                      }
                    }
                  : mode === "edit"
                    ? (e) => onObjectKeyDown(e, "table", t.id, t.name, pos.x, pos.y)
                    : undefined
              }
              draggable={!onSelect && movableInView}
              onDragStart={
                movableInView
                  ? (e) => {
                      e.dataTransfer.setData("text/plain", t.reservationId ?? t.id);
                      e.dataTransfer.effectAllowed = "move";
                    }
                  : undefined
              }
              onPointerDown={(e) => startDrag(e, "table", t.id, placedTable(t))}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onDragOver={(e) => {
                if (mode === "view" && !t.occupied) e.preventDefault();
              }}
              onDrop={(e) => {
                if (mode === "view" && !t.occupied) {
                  e.preventDefault();
                  const reservationId = e.dataTransfer.getData("text/plain");
                  if (reservationId) onMove?.(reservationId, t.id);
                }
              }}
              onClick={() => {
                if (onSelect) onSelect(t.id);
                else if (mode === "view" && !t.occupied) onSeat?.(t.id);
              }}
            >
              <div className="absolute inset-0" style={{ transform: `rotate(${rotation}deg)` }}>
                {chairPositions(shape, t.seats, size).map((c, i) => (
                  <div
                    key={i}
                    className={cn(
                      "absolute h-[15px] w-[17px] rounded-[5px] border border-wood-edge bg-wood",
                      skin.chairShadow,
                    )}
                    style={{
                      left: NODE / 2 + c.x - 8.5,
                      top: NODE / 2 + c.y - 7.5,
                      transform: `rotate(${(Math.atan2(c.y, c.x) * 180) / Math.PI + 90}deg)`,
                    }}
                  >
                    <div className="absolute inset-x-0 top-0 h-[4px] rounded-t-[5px] bg-wood-edge" />
                    <div
                      className={cn(
                        "absolute inset-x-[2px] top-[5px] bottom-[1px] rounded-[3px] transition-colors",
                        t.occupied ? "bg-success-soft" : "bg-tabletop",
                      )}
                    />
                  </div>
                ))}
                <div
                  className={cn(
                    "absolute flex flex-col items-center justify-center border-2 text-center transition-colors group-focus-visible:ring-[3px] group-focus-visible:ring-foreground group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background",
                    skin.tableShadow,
                    shape === "round" ? "rounded-full" : shape === "oval" ? "rounded-[50%]" : "rounded-lg",
                    t.occupied
                      ? "border-success bg-success-soft text-success"
                      : shape === "round"
                        ? "border-border bg-tabletop text-[oklch(0.25_0.02_70)]"
                        : "border-wood-edge bg-wood text-[oklch(0.25_0.02_70)]",
                    !t.occupied && mode === "view" && "group-hover:border-primary group-hover:ring-2 group-hover:ring-primary/40",
                    !t.occupied && t.next?.soon && "border-dashed border-warning ring-2 ring-warning/60",
                    selected?.has(t.id) && "ring-4 ring-primary ring-offset-2 ring-offset-background",
                  )}
                  style={{
                    left: NODE / 2 - size.w / 2,
                    top: NODE / 2 - size.h / 2,
                    width: size.w,
                    height: size.h,
                    ...(!t.occupied && shape !== "round" ? { backgroundImage: WOOD_GRAIN } : {}),
                  }}
                >
                  <div
                    className="flex flex-col items-center justify-center"
                    style={{ transform: `rotate(${-rotation}deg)` }}
                  >
                    {/* The name is drawn upright, so on a turned table it has only the room a level line has across
                        it. The whole name stays in the tooltip and is what a screen reader hears. */}
                    {label.name && (
                      <span
                        title={t.name}
                        aria-hidden={written ? undefined : true}
                        className={cn(
                          "font-semibold leading-tight",
                          label.name.lines === 1 ? "block truncate" : "line-clamp-2 text-balance [overflow-wrap:normal]",
                        )}
                        style={{ maxWidth: label.name.maxWidth, ...textStyle }}
                      >
                        {label.name.text}
                      </span>
                    )}
                    {!written && <span className="sr-only">{t.name}</span>}
                    {/* Blank text between the drawn parts is not rendered in a flex box, but it makes the drawn text read
                        "Mesa 6 Ana 4 pax", the start of the accessible name (WCAG 2.5.3). */}
                    {t.occupied && " "}
                    {t.occupied ? (
                      label.count && (
                        <span
                          className={cn(
                            "flex max-w-full leading-tight",
                            shallow ? "items-baseline justify-center gap-1" : "flex-col items-center",
                          )}
                          style={{ maxWidth: label.detailWidth, ...textStyle }}
                        >
                          {label.guest && <span className="max-w-full truncate font-medium">{t.guestName}</span>}
                          {" "}
                          <span className="shrink-0 whitespace-nowrap">{pax}</span>
                        </span>
                      )
                    ) : (
                      <>
                        {t.next ? (
                          <span className="font-semibold leading-tight whitespace-nowrap tabular-nums" style={textStyle}>
                            {t.next.time}
                          </span>
                        ) : (
                          label.count && (
                            <span aria-hidden="true" className="font-medium leading-tight" style={textStyle}>
                              {t.seats}
                            </span>
                          )
                        )}
                        {seatable && (
                          <span className="sr-only">
                            {tr("floor.table.seatable", { seats: tr("common.seats", { count: t.seats }) })}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
              {mode === "view" && t.occupied && t.dietary && <DietaryMark dietary={t.dietary} />}
              {overdue != null && (
                <span
                  aria-hidden="true"
                  data-slot="overdue-mark"
                  className="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 rounded-full border border-warning bg-warning-soft font-semibold leading-tight whitespace-nowrap text-warning tabular-nums"
                  style={{ top: NODE / 2 + size.h / 2 - 2, padding: `${1 / scale}px ${5 / scale}px`, ...textStyle }}
                >
                  {fitUnder(
                    [tr("floor.table.overdue", { minutes: overdue }), tr("floor.table.overdueShort", { minutes: overdue })],
                    middleOf(t),
                    tables.filter((other) => other.id !== t.id).map(middleOf),
                    scale,
                  )}
                </span>
              )}
              {mode === "edit" && (
                <button
                  type="button"
                  aria-label={tr("floor.rotateNamed", { name: t.name })}
                  style={handleStyle}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => rotate(t.id, rotation, "table")}
                  className={cn(HANDLE, HANDLE_LEFT)}
                >
                  <RotateCwIcon className="size-3" />
                </button>
              )}
            </div>
            </FloorTableCard>
          );
        })}
        </FromCorner>
      </div>
      </div>
      </div>
      {(["left", "right"] as const).map((side) => (
        <div
          key={side}
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-0 w-6 from-foreground/15 to-transparent transition-opacity duration-200",
            side === "left" ? "left-0 bg-gradient-to-r" : "right-0 bg-gradient-to-l",
            more[side] ? "opacity-100" : "opacity-0",
          )}
        />
      ))}
      </div>
      {/* Under the plan, so that its coming and going does not move what is being edited. The status stays mounted:
          one that arrives with its words is often not read out. */}
      {mode === "edit" && frame && (
        <div className={cn(stopped && "flex flex-wrap items-center justify-between gap-2 border-t bg-card py-1 pl-3 pr-1 text-xs text-muted-foreground")}>
          <span role="status">{stopped ? tr("floor.edit.viewEnds") : ""}</span>
          {stopped && (
            <Button type="button" variant="ghost" size="sm" className="min-h-11 shrink-0 text-foreground" onClick={giveMoreRoom}>
              {tr("floor.edit.moreRoom")}
            </Button>
          )}
        </div>
      )}
      {fit < 1 && (
        <div className="flex items-center justify-between gap-2 border-t bg-card py-1 pl-3 pr-1 text-xs text-muted-foreground">
          <span>
            {zoom === "fit" && allShown
              ? tr(frame ? "floor.zoom.fittedZone" : "floor.zoom.fitted", { percent: Math.round(fit * 100) })
              : tr("floor.zoom.scrollHint")}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 text-foreground"
            onClick={() => setZoomChoice(zoom === "fit" ? "actual" : "fit")}
          >
            {zoom === "fit" ? <MaximizeIcon className="size-4" /> : <MinimizeIcon className="size-4" />}
            {zoom === "fit" ? tr("floor.zoom.actual") : tr("floor.zoom.fit")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** A mark on a table whose booking has allergies or a diet recorded. The table's card says which. */
function DietaryMark({ dietary }: { dietary: Dietary }) {
  const risk = isAllergyRisk(dietary);
  const Icon = risk ? TriangleAlertIcon : UtensilsIcon;
  return (
    <span
      aria-hidden="true"
      data-slot="dietary-mark"
      className={cn(
        "pointer-events-none absolute -top-1 -right-1 z-10 flex size-7 items-center justify-center rounded-full border-2 shadow-sm",
        risk ? "border-card bg-destructive text-background" : "border-foreground bg-card text-foreground",
      )}
    >
      <Icon className="size-4" />
    </span>
  );
}
