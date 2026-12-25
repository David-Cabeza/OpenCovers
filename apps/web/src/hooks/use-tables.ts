import { useQuery } from "@tanstack/react-query";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import { liveQuery } from "@/lib/refresh";

export function useTables(venueId: string | null, { live = false }: { live?: boolean } = {}) {
  return useQuery({
    queryKey: ["tables", venueId],
    queryFn: () => api.listTables(venueId as string),
    enabled: Boolean(venueId),
    ...(live ? liveQuery : {}),
  });
}

/** Names tables the way the messages do, or nothing without tables or before their names are known. */
export function useTablesText(venueId: string) {
  const t = useT();
  const tables = useTables(venueId).data?.tables;
  return (ids: string[] = []) =>
    tables !== undefined && ids.length > 0 && `${t("reservation.tables")}: ${ids.map((id) => tables.find((one) => one.id === id)?.name ?? id).join(", ")}`;
}
