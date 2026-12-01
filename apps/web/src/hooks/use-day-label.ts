import { useServices } from "@/hooks/use-services";
import { useT } from "@/i18n";
import { longDate } from "@/lib/date";
import { hasLateService } from "@/lib/night";

/** The heading of a day. It reads as a night where the venue has a service after midnight, and only there. */
export function useDayLabel(venueId: string, dayChangeTime: string) {
  const t = useT();
  const nights = hasLateService(useServices(venueId).data?.services ?? [], dayChangeTime);
  return (day: string) => (nights ? t("dates.nightOf", { date: longDate(day) }) : longDate(day));
}
