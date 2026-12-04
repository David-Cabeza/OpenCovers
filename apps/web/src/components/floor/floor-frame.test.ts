import { describe, expect, it } from "vitest";
import { dragFloor, holding, roomAround, stuckSides, widened } from "./floor-frame";

const placed = (x: number, y: number) => ({ x, y, box: { left: x - 6, top: y - 6, right: x + 86, bottom: y + 86 } });
const frame = roomAround(placed(600, 400).box);

describe("the editor's frame", () => {
  it("leaves room around what it holds, and none beyond the plan's corner", () => {
    expect(frame).toEqual({ left: 498, top: 298, right: 782, bottom: 582 });
    expect(roomAround(placed(8, 8).box)).toMatchObject({ left: 0, top: 0 });
  });

  it("lets a pointer go no further than where the frame stays as it is", () => {
    const min = dragFloor(frame, placed(600, 400));
    expect(min.x).toBeLessThan(600);
    expect(holding(frame, [placed(min.x, min.y).box])).toEqual(frame);
    expect(stuckSides(frame, [placed(min.x, 400)])).toEqual({ left: true, top: false });
    expect(stuckSides(frame, [placed(600, 400)])).toEqual({ left: false, top: false });
  });

  it("grows to hold what leaves it, and never into the negative for overhang alone", () => {
    expect(holding(frame, [placed(900, 400).box]).right).toBe(1010);
    expect(holding(frame, [placed(0, 0).box])).toMatchObject({ left: 0, top: 0 });
  });

  it("widens only the sides asked for, down to the corner", () => {
    expect(widened(frame, { left: true, top: false })).toMatchObject({ left: 402, top: 298 });
    expect(widened({ ...frame, top: 40 }, { left: false, top: true }).top).toBe(0);
  });
});
