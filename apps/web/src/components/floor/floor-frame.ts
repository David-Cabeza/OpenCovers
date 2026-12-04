import { SNAP } from "./floor-keys";

// A frame is the part of the plan on screen, in plan pixels. It only says where to draw from: tables and elements keep
// the coordinates they are saved with, so nothing has to be translated back before a write.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A table or element: the position that is saved, and everything it takes on the plan. */
export interface Placed {
  x: number;
  y: number;
  box: Box;
}

/** Room left between what a frame holds and its edge, as the whole plan leaves at its right and bottom edges. */
export const EDGE = 24;
/** The same in the editor, where it is also the space to drag into: a little more than a table. */
export const ROOM = 96;

export const union = (boxes: Box[]): Box => ({
  left: Math.min(...boxes.map((b) => b.left)),
  top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)),
  bottom: Math.max(...boxes.map((b) => b.bottom)),
});

// Left of and above the plan's own corner there is nowhere to put anything, so no room is left there.
const padded = (b: Box, room: number): Box => ({
  left: Math.floor(Math.max(b.left - room, Math.min(0, b.left))),
  top: Math.floor(Math.max(b.top - room, Math.min(0, b.top))),
  right: Math.ceil(b.right + room),
  bottom: Math.ceil(b.bottom + room),
});

/** The editor's frame around `content`, with room to drag into on every side. */
export const roomAround = (content: Box): Box => padded(content, ROOM);

/** The room an element takes once turned. */
export function itemBounds(item: { posX: number; posY: number; width: number; height: number; rotation?: number }): Box {
  const turned = (item.rotation ?? 0) % 180 !== 0;
  const w = turned ? item.height : item.width;
  const h = turned ? item.width : item.height;
  const x = item.posX + item.width / 2;
  const y = item.posY + item.height / 2;
  return { left: x - w / 2, top: y - h / 2, right: x + w / 2, bottom: y + h / 2 };
}

/**
 * `frame`, grown where it has to be to hold every box. It never shrinks. It grows no further left or up than the plan's
 * corner, even for chairs that reach past it: the whole plan cuts those too, and following them would move the picture.
 */
export const holding = (frame: Box, boxes: Box[]): Box =>
  union([frame, ...boxes.map((b) => padded({ ...b, left: Math.max(0, b.left), top: Math.max(0, b.top) }, EDGE))]);

// The same room `holding` keeps, so a drag that goes this far leaves the frame as it is.
const limit = (edge: number, overhang: number) => Math.ceil((edge + EDGE + overhang) / SNAP) * SNAP;

/**
 * The lowest position a pointer can drag an object to. In a frame that starts inside the plan this is the edge of the
 * frame, so the object cannot be dragged out of sight and the frame never has to move under the pointer.
 */
export function dragFloor(frame: Box | undefined, o: Placed): { x: number; y: number } {
  return {
    x: frame && frame.left > 0 ? Math.min(o.x, limit(frame.left, o.x - o.box.left)) : 0,
    y: frame && frame.top > 0 ? Math.min(o.y, limit(frame.top, o.y - o.box.top)) : 0,
  };
}

/** The sides of the frame where an object has gone as far as a pointer can take it, though the plan goes on. */
export function stuckSides(frame: Box, objects: Placed[]): { left: boolean; top: boolean } {
  return {
    left: frame.left > 0 && objects.some((o) => o.x > 0 && o.x <= limit(frame.left, o.x - o.box.left)),
    top: frame.top > 0 && objects.some((o) => o.y > 0 && o.y <= limit(frame.top, o.y - o.box.top)),
  };
}

export const widened = (frame: Box, sides: { left: boolean; top: boolean }): Box => ({
  ...frame,
  left: sides.left ? Math.max(0, frame.left - ROOM) : frame.left,
  top: sides.top ? Math.max(0, frame.top - ROOM) : frame.top,
});
