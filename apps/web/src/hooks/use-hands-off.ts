import { useCallback, useEffect, useRef } from "react";

/**
 * Answers a function that settles once no finger or button is down and nothing is being dragged, so the screen does not
 * change under a hand. A drop then goes with what the person saw, and the engine refuses it if that is old.
 */
export function useHandsOff(): () => Promise<void> {
  const pointers = useRef(new Set<number>());
  const dragging = useRef(false);
  const waiting = useRef<(() => void)[]>([]);

  useEffect(() => {
    const settle = () => {
      if (pointers.current.size > 0 || dragging.current) return;
      for (const go of waiting.current.splice(0)) go();
    };
    const down = (e: PointerEvent) => {
      // A drag whose element left the page never says it ended.
      dragging.current = false;
      if (e.isPrimary) pointers.current.clear();
      pointers.current.add(e.pointerId);
    };
    const up = (e: PointerEvent) => {
      pointers.current.delete(e.pointerId);
      settle();
    };
    // The browser cancels the pointer of a drag of its own, which goes on until `dragend`.
    const dragStart = () => {
      dragging.current = true;
    };
    const dragEnd = () => {
      dragging.current = false;
      settle();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("dragstart", dragStart, true);
    window.addEventListener("dragend", dragEnd, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("dragstart", dragStart, true);
      window.removeEventListener("dragend", dragEnd, true);
      pointers.current.clear();
      dragEnd();
    };
  }, []);

  return useCallback(
    () =>
      pointers.current.size > 0 || dragging.current
        ? new Promise<void>((resolve) => waiting.current.push(resolve))
        : Promise.resolve(),
    [],
  );
}
