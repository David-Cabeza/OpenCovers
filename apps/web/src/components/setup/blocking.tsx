import type { Ref } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import { Group } from "./form-parts";

/** The values a save accepts (C133). */
export const BLOCKING_MIN = 1;
export const BLOCKING_MAX = 6;

/** The years typed, or null when a save would not accept them. */
export function parseBlockingYears(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const years = Number(value);
  return years >= BLOCKING_MIN && years <= BLOCKING_MAX ? years : null;
}

export function BlockingField({
  value,
  onChange,
  inputRef,
  demo,
}: {
  value: string;
  onChange: (value: string) => void;
  inputRef: Ref<HTMLInputElement>;
  /** The hosted demo seals nothing, and says so. */
  demo: boolean;
}) {
  const t = useT();
  const invalid = parseBlockingYears(value) === null;
  return (
    <Group title={t("setup.blocking.title")} description={t("setup.blocking.description")}>
      <div className="space-y-2">
        <Label htmlFor="blocking-years">{t("setup.blocking.label")}</Label>
        <Input
          id="blocking-years"
          ref={inputRef}
          type="number"
          inputMode="numeric"
          min={BLOCKING_MIN}
          max={BLOCKING_MAX}
          step={1}
          className="w-40"
          aria-invalid={invalid}
          aria-describedby={`blocking-years-help${invalid ? " blocking-years-error" : ""}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        {invalid && (
          <p id="blocking-years-error" role="alert" className="text-sm text-destructive">
            {t("setup.blocking.invalid", { min: BLOCKING_MIN, max: BLOCKING_MAX })}
          </p>
        )}
        <div id="blocking-years-help" className="space-y-1 text-sm text-muted-foreground">
          <p>{t("setup.blocking.help", { min: BLOCKING_MIN, max: BLOCKING_MAX })}</p>
          <p>{t("setup.blocking.scope")}</p>
          {demo && <p>{t("setup.blocking.demo")}</p>}
        </div>
      </div>
    </Group>
  );
}
