import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";

export interface SwipeAction {
  label: string;
  tone: "primary" | "neutral" | "danger";
  onPick: () => void;
}

const ACTION_WIDTH = 96;
/** A finger held longer than this before moving is dragging the booking, not swiping it. */
const SWIPE_WITHIN_MS = 300;

const TONES = {
  primary: "bg-primary text-primary-foreground",
  neutral: "bg-secondary text-secondary-foreground",
  danger: "bg-destructive text-background",
};

/**
 * A row that a finger slides aside to reach its actions, as on a phone. Sliding only shows them: nothing happens until
 * one is tapped. Every action is also in the booking's panel, for a mouse or a keyboard.
 */
export function SwipeRow({ start, end, children }: { start: SwipeAction[]; end: SwipeAction[]; children: ReactNode }) {
  const [offset, setOffset] = useState(0);
  const gesture = useRef<{ x: number; y: number; at: number; from: number; swiping: boolean } | null>(null);
  const swiped = useRef(false);
  const max = start.length * ACTION_WIDTH;
  const min = -end.length * ACTION_WIDTH;

  // One row open at a time: a touch anywhere else closes it.
  const row = useRef<HTMLDivElement>(null);
  const open = offset !== 0;
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!row.current?.contains(e.target as Node)) setOffset(0);
    };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [open]);

  const settle = () => {
    if (!gesture.current?.swiping) return;
    gesture.current = null;
    setOffset((now) => (now > ACTION_WIDTH / 2 ? max : now < -ACTION_WIDTH / 2 ? min : 0)); // i18n-ok
  };

  const actions = (list: SwipeAction[], side: "left-0" | "right-0") => (
    <div className={cn("absolute inset-y-0 flex", side)}>
      {list.map((a) => (
        <button
          key={a.label}
          type="button"
          style={{ width: ACTION_WIDTH }}
          className={cn("h-full px-2 text-sm font-semibold", TONES[a.tone])}
          onClick={() => {
            setOffset(0);
            a.onPick();
          }}
        >
          {a.label}
        </button>
      ))}
    </div>
  );

  return (
    <div ref={row} className="relative overflow-hidden">
      {offset > 0 && actions(start, "left-0")}
      {offset < 0 && actions(end, "right-0")}
      <div
        data-slot="swipe-row"
        className={cn("relative touch-pan-y", offset !== 0 && "bg-card shadow-md")}
        style={offset ? { transform: `translateX(${offset}px)` } : undefined}
        onPointerDown={(e) => {
          swiped.current = false;
          if (e.pointerType !== "mouse") gesture.current = { x: e.clientX, y: e.clientY, at: e.timeStamp, from: offset, swiping: false };
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g) return;
          const dx = e.clientX - g.x;
          if (!g.swiping) {
            if (e.timeStamp - g.at > SWIPE_WITHIN_MS) gesture.current = null;
            else if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(e.clientY - g.y) * 1.5) {
              g.swiping = true;
              swiped.current = true;
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }
            return;
          }
          setOffset(Math.min(max, Math.max(min, g.from + dx)));
        }}
        onPointerUp={settle}
        onPointerCancel={settle}
        onClickCapture={(e) => {
          // A swipe is not a tap, and a tap on a row slid open only closes it.
          if (swiped.current || offset !== 0) {
            e.stopPropagation();
            if (!swiped.current) setOffset(0);
            swiped.current = false;
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
