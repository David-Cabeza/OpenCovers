import { useServices } from "@/hooks/use-services";
import { opensBeforeDayChange } from "@/lib/night";

/**
 * Whether a night also needs the next day's grid. Undefined until the services are known. When they cannot be read it
 * says yes, since reading both grids is right either way.
 */
export function useOpensBeforeDayChange(venueId: string | null, dayChangeTime: string): boolean | undefined {
  const services = useServices(venueId);
  if (dayChangeTime === "00:00") return false;
  if (services.data) return opensBeforeDayChange(services.data.services, dayChangeTime);
  return services.isError ? true : undefined;
}
