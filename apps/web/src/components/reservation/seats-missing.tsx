import { TriangleAlertIcon } from "lucide-react";
import { Pill } from "@/components/pill";
import { useT } from "@/i18n";

/** Warns that a booking's tables do not seat its party. Only a warning: staff may add chairs on purpose. */
export function SeatsMissing({ count }: { count: number }) {
  const t = useT();
  if (count === 0) return null;
  return (
    <Pill tone="warning" className="gap-1 px-2 py-0.5">
      <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
      {t("reservation.seatsMissing", { count })}
    </Pill>
  );
}
