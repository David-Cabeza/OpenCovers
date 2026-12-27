import { ClockAlertIcon } from "lucide-react";
import { Pill } from "@/components/pill";
import { useT } from "@/i18n";

/** Says that a party still at its table has run past its planned end (C159). Nothing while it is within its time. */
export function Overdue({ minutes }: { minutes: number | null | undefined }) {
  const t = useT();
  if (minutes == null) return null;
  return (
    <Pill tone="warning" className="gap-1 px-2 py-0.5">
      <ClockAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
      {t("reservation.overdue", { minutes })}
    </Pill>
  );
}
