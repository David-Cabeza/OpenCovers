import type { Ref } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT, type MessageKey } from "@/i18n";
import { Group } from "./form-parts";

/** The values a save accepts when it changes the period (C111). */
export const RETENTION_MIN = 30;
export const RETENTION_MAX = 1095;

/** The days typed, or null when a save would not accept them as a new value. */
export function parseRetentionDays(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const days = Number(value);
  return days >= RETENTION_MIN && days <= RETENTION_MAX ? days : null;
}

export function RetentionField({
  value,
  stored,
  onChange,
  inputRef,
}: {
  value: string;
  stored: number;
  onChange: (value: string) => void;
  inputRef: Ref<HTMLInputElement>;
}) {
  const t = useT();
  return (
    <Group title={t("setup.retention.title")} description={t("setup.retention.description")}>
      <div className="space-y-2">
        <Label htmlFor="retention-days">{t("setup.retention.label")}</Label>
        <Input
          id="retention-days"
          ref={inputRef}
          type="number"
          inputMode="numeric"
          min={RETENTION_MIN}
          max={RETENTION_MAX}
          step={1}
          className="w-40"
          aria-describedby="retention-days-help"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <div id="retention-days-help" className="space-y-1 text-sm text-muted-foreground">
          {parseRetentionDays(String(stored)) === null && <p>{t("setup.retention.outside", { days: stored })}</p>}
          <p>{t("setup.retention.help", { min: RETENTION_MIN, max: RETENTION_MAX })}</p>
        </div>
      </div>
    </Group>
  );
}

const DELETED: MessageKey[] = [
  "setup.retention.deletes.guests",
  "setup.retention.deletes.bookings",
  "setup.retention.deletes.waitlist",
  "setup.retention.deletes.events",
  "setup.retention.deletes.blocklist",
];

/** Asked before a save that shortens the period: the next retention run deletes for good. */
export function ShortenRetentionDialog({
  change,
  pending,
  onConfirm,
  onClose,
  onCloseAutoFocus,
}: {
  change: { from: number; to: number } | null;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const t = useT();
  const from = change?.from ?? 0;
  const to = change?.to ?? 0;
  return (
    <ConfirmDialog
      open={change !== null}
      title={t("setup.retention.confirmTitle", { to })}
      description={
        <div className="space-y-3">
          <p>{t("setup.retention.confirmLead", { from, to })}</p>
          <ul className="list-disc space-y-1 pl-5">
            {DELETED.map((key) => (
              <li key={key}>{t(key, { days: to })}</li>
            ))}
          </ul>
          <p>{t("setup.retention.confirmKept")}</p>
          <p className="font-medium text-foreground">{t("setup.retention.confirmUndone")}</p>
          <p className="font-medium text-foreground">{t("setup.retention.confirmNotice", { days: to })}</p>
        </div>
      }
      confirmLabel={t("setup.retention.confirmLabel", { days: to })}
      keepLabel={t("setup.retention.keepLabel", { days: from })}
      pending={pending}
      onConfirm={onConfirm}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}
