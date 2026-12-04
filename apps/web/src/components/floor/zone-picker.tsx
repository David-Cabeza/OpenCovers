import { TriangleAlertIcon } from "lucide-react";
import { cn } from "cn";
import { useT } from "@/i18n";

export interface ZoneOption {
  /** null is every zone, "" the tables with none. */
  zone: string | null;
  total: number;
  /** Left out where the plan is arranged rather than served, which then counts tables only. */
  occupied?: number;
  allergyRisk?: boolean;
}

/** Which part of the floor plan to look at. It wraps rather than scrolls, so no zone and its warning are out of sight. */
export function ZonePicker({
  options,
  selected,
  onSelect,
}: {
  options: ZoneOption[];
  selected: string | null;
  onSelect: (zone: string | null) => void;
}) {
  const t = useT();
  return (
    <div role="group" aria-label={t("floor.zones.group")} className="flex flex-wrap gap-2">
      {options.map((o) => {
        const pressed = o.zone === selected;
        return (
          <button
            key={o.zone === null ? "all" : `zone:${o.zone}`}
            type="button"
            aria-pressed={pressed}
            onClick={() => onSelect(o.zone)}
            className={cn(
              "inline-flex min-h-11 min-w-11 max-w-full items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              pressed ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent",
            )}
          >
            <span className="truncate">
              {o.zone === null ? t("floor.zones.all") : o.zone || t("floor.move.noZone")}
            </span>{" "}
            <span className={cn("shrink-0 font-normal tabular-nums", !pressed && "text-muted-foreground")}>
              <span aria-hidden="true">{o.occupied === undefined ? o.total : `${o.occupied}/${o.total}`}</span>
              <span className="sr-only">
                {o.occupied === undefined
                  ? t("floor.zones.tables", { count: o.total })
                  : t("floor.zones.occupied", { occupied: o.occupied, total: o.total })}
              </span>
            </span>
            {o.allergyRisk && (
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-destructive text-background">
                <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
                <span className="sr-only">, {t("floor.zones.allergy")}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
