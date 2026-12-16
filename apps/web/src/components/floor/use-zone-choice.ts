import { useEffect } from "react";
import { useZoneParam, type ZonePlace } from "@/lib/zone-param";
import { zoneGroups } from "./floor-zones";

/**
 * The zones of `tables` and the one on screen, undefined for every table. `tables` is undefined while there are none
 * to judge the address by.
 */
export function useZoneChoice<T extends { zone: string }>( // i18n-ok
  place: ZonePlace,
  venueId: string,
  tables: T[] | undefined,
  isRefetching: boolean,
) {
  const [picked, setZone] = useZoneParam(venueId, place);
  const zones = zoneGroups(tables ?? []);
  // A zone the venue no longer has, or the only group there is, shows every table.
  const zone = zones.length > 1 ? zones.find((z) => z.zone === picked) : undefined;
  // It also leaves the address, so a zone made later under that name is not picked by itself.
  const vanished = !isRefetching && tables !== undefined && picked !== null && !zones.some((z) => z.zone === picked);
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (vanished) setZone(null);
  }, [vanished, setZone]);
  return { zones, zone, setZone };
}
