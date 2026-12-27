import { useCallback, useRef } from "react";
import type { PublicDay } from "./api";
import { formatDate, formatWeekdayShort } from "./dates";
import type { MessageId, Translate } from "./messages";
import { isSelectable } from "./strip";

const NAME: Record<"available" | "full" | "closed", MessageId> = {
  available: "strip.dayAvailable",
  full: "strip.dayFull",
  closed: "strip.dayClosed",
};

const chipShape = {
  available: "border-border bg-surface text-text",
  // Dashed outline and no fill: a full day looks different without relying on colour.
  full: "border-dashed border-text bg-transparent text-text",
  // Muted, struck through and without a hover state: a closed day cannot be picked.
  closed: "border-transparent bg-transparent text-muted line-through opacity-70",
} as const;

/** The small mark under a day, and in the legend: a dot, a ring or a dash. Decorative, the name says the state. */
function Mark({ status, spaced = true }: { status: "available" | "full" | "closed"; spaced?: boolean }) {
  const base = `${spaced ? "mt-1 " : ""}block shrink-0`;
  if (status === "closed") return <span aria-hidden="true" className={`${base} h-0.5 w-2 rounded-full bg-current`} />;
  return (
    <span
      aria-hidden="true"
      className={`${base} h-2 w-2 rounded-full ${status === "full" ? "border-2 border-current" : "bg-current"}`}
    />
  );
}

const arrow =
  "inline-flex min-h-11 min-w-10 shrink-0 items-center justify-center rounded-oc border border-border bg-surface " +
  "text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-40";

export function DayStrip(props: {
  days: PublicDay[];
  selected: string;
  t: Translate;
  locale: string;
  onSelect(date: string): void;
  /** Absent when there is no previous (or next) page: the button is then disabled. */
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const { days, selected, t, locale } = props;
  const pressed = useRef(false);

  // Runs once for each day that becomes the chosen one, and jumps: a strip that slides puts another day under the
  // finger. A day the guest pressed is already in view, so it stays where it is. Moves the strip itself, never the page:
  // scrollIntoView would also scroll the host page when the widget is framed.
  const bringIntoView = useCallback((chip: HTMLElement | null) => {
    if (!chip) return;
    const box = chip.parentElement!;
    if (!pressed.current) box.scrollLeft = chip.offsetLeft - box.clientWidth / 2 + chip.offsetWidth / 2;
    pressed.current = false;
  }, []);

  return (
    <div className="space-y-2">
      <div className="flex items-stretch gap-1">
        <button type="button" className={arrow} aria-label={t("strip.prev")} disabled={!props.onPrev} onClick={props.onPrev}>
          <span aria-hidden="true">‹</span>
        </button>
        {/* A scrolling box cuts what is drawn outside it, so the padding holds the days' focus rings. The side margins
            give back only half, so a day scrolled partly out still stops short of the arrow. No tab stop of its own:
            Firefox adds one, the mask cuts its ring, and each day is a button. */}
        <div
          role="group"
          aria-label={t("strip.label")}
          tabIndex={-1}
          className="relative -mx-0.5 -mt-1 flex min-w-0 flex-1 snap-x gap-1 overflow-x-auto p-1 [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {days.map((day) => {
            const status = day.status === "outside_window" ? "closed" : day.status;
            const isSelected = day.date === selected && isSelectable(day);
            const selectable = isSelectable(day);
            return (
              <button
                key={day.date}
                ref={isSelected ? bringIntoView : undefined}
                type="button"
                // Starts with the text drawn on the chip (weekday and number), so the name contains what is visible.
                aria-label={`${formatWeekdayShort(day.date, locale)} ${Number(day.date.slice(8))}, ${t(NAME[status], { date: formatDate(day.date, locale) })}`}
                aria-pressed={selectable ? isSelected : undefined}
                aria-disabled={selectable ? undefined : true}
                onClick={() => {
                  if (!selectable) return;
                  pressed.current = !isSelected;
                  props.onSelect(day.date);
                }}
                className={
                  "flex min-h-14 min-w-11 shrink-0 snap-center flex-col items-center justify-center rounded-oc border px-1 " +
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary " +
                  (isSelected ? "border-primary bg-primary text-on-primary" : chipShape[status]) +
                  (selectable ? "" : " cursor-default")
                }
              >
                <span aria-hidden="true" className="text-xs uppercase">
                  {formatWeekdayShort(day.date, locale)}
                </span>
                {/* Invisible in a flex column, but it makes the drawn text read "jue 26" for the name check. */}
                {" "}
                <span aria-hidden="true" className="text-base font-medium">
                  {Number(day.date.slice(8))}
                </span>
                <Mark status={status} />
              </button>
            );
          })}
        </div>
        <button type="button" className={arrow} aria-label={t("strip.next")} disabled={!props.onNext} onClick={props.onNext}>
          <span aria-hidden="true">›</span>
        </button>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted" aria-hidden="true">
        {(["available", "full", "closed"] as const).map((status) => (
          <li key={status} className="flex items-center gap-1.5">
            <Mark status={status} spaced={false} />
            {t(`strip.legend${status[0].toUpperCase()}${status.slice(1)}` as MessageId)}
          </li>
        ))}
      </ul>
    </div>
  );
}
