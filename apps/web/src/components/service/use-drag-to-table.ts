import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

const HOLD_MS = 350;
const SLOP = 10;

export interface Dragging {
  label: string;
  x: number;
  y: number;
  /** The table under the finger. */
  over: string | null;
}

const tableAt = (x: number, y: number): string | null =>
  document.elementFromPoint?.(x, y)?.closest("[data-object^='table:']")?.getAttribute("data-object")?.slice("table:".length) ?? null;

/**
 * Drags a booking onto a table with a finger (hold, then move) or a mouse (just move). The browser's own drag and drop
 * does not answer to touch. Anything inside the handlers that carries `data-drag-reservation` can be picked up.
 */
export function useDragToTable({ label, onDrop }: { label: (id: string) => string; onDrop: (reservationId: string, tableId: string) => void }) {
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const armed = useRef(false);
  const stop = useRef<() => void>(() => {});
  const latest = useRef({ label, onDrop });
  latest.current = { label, onDrop };

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    // Once a booking is picked up, the finger moves it and no longer scrolls the page.
    const hold = (e: TouchEvent) => {
      if (armed.current) e.preventDefault();
    };
    document.addEventListener("touchmove", hold, { passive: false });
    return () => {
      document.removeEventListener("touchmove", hold);
      stop.current();
    };
  }, []);

  function onPointerDown(down: ReactPointerEvent) {
    if (down.button > 0) return;
    const id = (down.target as Element).closest("[data-drag-reservation]")?.getAttribute("data-drag-reservation");
    if (!id) return;
    stop.current();
    const touch = down.pointerType !== "mouse";
    const arm = (x: number, y: number) => {
      armed.current = true;
      if (touch) navigator.vibrate?.(15);
      setDragging({ label: latest.current.label(id), x, y, over: tableAt(x, y) });
    };
    // biome-ignore lint/plugin/no-timers: ADR-0050 baseline: rework this and delete the comment
    const timer = touch ? setTimeout(() => arm(down.clientX, down.clientY), HOLD_MS) : undefined;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      const far = Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > SLOP;
      if (!armed.current) {
        if (!far) return;
        // A finger that moves before the hold is scrolling or swiping.
        if (touch) return end();
        arm(e.clientX, e.clientY);
      }
      setDragging((d) => d && { ...d, x: e.clientX, y: e.clientY, over: tableAt(e.clientX, e.clientY) });
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      const dropped = armed.current;
      end();
      if (!dropped) return;
      // Letting go is not also a tap on whatever is under the finger.
      const swallow = (click: Event) => click.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      // biome-ignore lint/plugin/no-timers: ADR-0050 baseline: rework this and delete the comment
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 50);
      const table = e.type === "pointerup" ? tableAt(e.clientX, e.clientY) : null;
      if (table) latest.current.onDrop(id, table);
    };
    function end() {
      clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      armed.current = false;
      setDragging(null);
    }
    stop.current = end;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  return {
    dragging,
    handlers: {
      onPointerDown,
      onContextMenu: (e: React.MouseEvent) => {
        if ((e.target as Element).closest("[data-drag-reservation]")) e.preventDefault();
      },
    },
  };
}
