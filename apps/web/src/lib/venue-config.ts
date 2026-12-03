import type { VenueConfig } from "@/lib/api";

/**
 * Whether the venue refuses new bookings from keys and guests because "Accepting reservations" is off (C108). Only an
 * instance that says it enforces the setting counts: on an older one it stops nothing.
 */
export const refusesOutsideBookings = (config: VenueConfig | undefined): boolean =>
  config?.capabilities?.enforcesEnabled === true && !config.enabled;
