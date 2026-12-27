import { useOnlineBooking } from "@/hooks/use-online-booking";
import { useServices } from "@/hooks/use-services";
import { useVenueConfig } from "@/hooks/use-venue-config";
import type { FloorTable, Reservation } from "@/lib/api";
import { tablesOffTheWeb, type WebSales } from "@/lib/off-the-web";

/** `tablesOffTheWeb` for a screen left open. None until everything it rests on is read. */
export function useTablesOffTheWeb(
  venueId: string,
  tables: FloorTable[] | undefined,
  reservations: Reservation[] | undefined,
  now: WebSales["now"],
): FloorTable[] {
  // Nothing more is read while no party has run over.
  const asked = tables?.some((table) => table.overdueMinutes != null) ? venueId : null;
  const config = useVenueConfig(asked, { watch: true }).data;
  const services = useServices(asked, { live: true }).data?.services;
  const online = useOnlineBooking(asked, { watch: true }).data;
  if (!tables || !reservations || !config || !services || !online) return [];
  return tablesOffTheWeb({ tables, reservations, services, config, online, now });
}
