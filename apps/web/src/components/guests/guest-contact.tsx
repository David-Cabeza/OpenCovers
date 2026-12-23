import { t } from "@/i18n";
import type { GuestSummary } from "@/lib/api";
import { cn } from "cn";

export const guestName = (guest: Pick<GuestSummary, "name">): string => guest.name || t("guests.noName");

export function GuestContact({ guest, className }: { guest: Pick<GuestSummary, "email" | "phone">; className?: string }) {
  return [guest.email, guest.phone]
    .filter((value): value is string => value !== null)
    .map((value) => (
      <span key={value} className={cn("block break-all", className)}>
        {value}
      </span>
    ));
}
