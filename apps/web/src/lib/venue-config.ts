import type { VenueConfig } from "@/lib/api";

/**
 * Whether the venue refuses new bookings from keys and guests because "Accepting reservations" is off (C108). Only an
 * instance that says it enforces the setting counts: on an older one it stops nothing.
 */
export const refusesOutsideBookings = (config: VenueConfig | undefined): boolean =>
  config?.capabilities?.enforcesEnabled === true && !config.enabled;

/** What a booking holds its tables for when the venue sets no turn times (`turnTimes` in the contract). */
const DEFAULT_TURN = 120;

/** The minutes a new booking of this size holds its tables for, as the engine counts them (C21). */
export function turnOf(config: VenueConfig, partySize: number): number {
  const rows = config.turnTimes ?? [];
  return (rows.find((row) => row.upTo >= partySize) ?? rows.at(-1))?.minutes ?? DEFAULT_TURN;
}
