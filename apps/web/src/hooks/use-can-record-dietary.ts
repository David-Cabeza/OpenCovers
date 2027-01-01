import { canEditSetup, useNavigation } from "@/components/layout/navigation";
import { useVenueConfig } from "@/hooks/use-venue-config";
import type { Dietary } from "@/lib/dietary";

/**
 * Whether this person can write allergies and diets here: the instance takes them and the role can write. It gates
 * only writing. A recorded value is shown whenever the server sends one, so a failed config read cannot hide it. Nor can
 * it stop a withdrawal: the server sends a `recorded` value only while it takes them.
 */
export function useCanRecordDietary(venueId: string, recorded?: Dietary): boolean {
  const role = useNavigation()?.role;
  const { data } = useVenueConfig(venueId);
  return (data ? data.dietaryEnabled === true : recorded !== undefined) && canEditSetup(role);
}
