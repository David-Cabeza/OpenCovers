import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { errorMessage, isUnknownOutcome, writeErrorMessage } from "@/lib/error-message";
import { useT } from "@/i18n";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LoadError } from "@/components/load-error";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { FloorCanvas } from "@/components/floor/floor-canvas";
import { spotInZone } from "@/components/floor/floor-zones";
import { useZoneChoice } from "@/components/floor/use-zone-choice";
import { ZonePicker } from "@/components/floor/zone-picker";
import { ZonePlan } from "./zone-plan";
import { useTables } from "@/hooks/use-tables";
import { useFloorItems } from "@/hooks/use-floor-items";
import { api } from "@/lib/api";
import { FLOOR_ITEM_TYPES } from "@/lib/floor-item-types";

type NewItem = Parameters<typeof api.addFloorItem>[1] & { width: number; height: number };

export function FloorEditor({ venueId }: { venueId: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data: tablesData, isPending, isError, error, isRefetching, refetch } = useTables(venueId);
  const { data: itemsData, isPending: itemsPending } = useFloorItems(venueId);
  const tables = tablesData?.tables ?? [];
  const items = itemsData?.items ?? [];
  const { zones, zone, setZone } = useZoneChoice("editor", venueId, tables.length > 0 ? tables : undefined, isRefetching);

  // Somebody else may have deleted what was moved: reading the plan again takes it off.
  const moveFailed = (err: unknown, list: "tables" | "floor-items") => {
    toast.error(errorMessage(err, t("setup.floor.moveFailed")));
    void queryClient.invalidateQueries({ queryKey: [list, venueId] });
  };

  const positionTable = useMutation({
    mutationFn: ({ tableId, layout }: { tableId: string; layout: { x?: number; y?: number; rotation?: number } }) =>
      api.updateTableLayout(venueId, tableId, layout),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["tables", venueId] });
      void queryClient.invalidateQueries({ queryKey: ["floor", venueId] });
    },
    onError: (err) => moveFailed(err, "tables"),
  });

  const updateItem = useMutation({
    mutationFn: ({
      itemId,
      layout,
    }: {
      itemId: string;
      layout: { x?: number; y?: number; rotation?: number; width?: number; height?: number };
    }) => api.updateFloorItemLayout(venueId, itemId, layout),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["floor-items", venueId] });
    },
    onError: (err) => moveFailed(err, "floor-items"),
  });

  // Elements asked for and not yet answered: the next one has to keep clear of them too.
  const asked = useRef<NewItem[]>([]);
  const answered = (body: NewItem) => {
    asked.current = asked.current.filter((x) => x !== body);
  };
  const addItem = useMutation({
    mutationFn: (body: NewItem) => api.addFloorItem(venueId, body),
    onSuccess: (list, body) => {
      queryClient.setQueryData(["floor-items", venueId], list);
      answered(body);
      void queryClient.invalidateQueries({ queryKey: ["floor-items", venueId] });
    },
    onError: (err, body) => {
      answered(body);
      if (isUnknownOutcome(err)) void queryClient.invalidateQueries({ queryKey: ["floor-items", venueId] });
      toast.error(writeErrorMessage(err, t("setup.floor.addFailed")));
    },
  });

  function add(type: string) {
    const cfg = FLOOR_ITEM_TYPES[type];
    if (!cfg) return;
    const size = { width: cfg.width, height: cfg.height };
    const pending = asked.current.map((x) => ({ ...x, posX: x.posX ?? 0, posY: x.posY ?? 0 }));
    const body: NewItem = { type, label: cfg.label, ...size, ...(zone && spotInZone(zone.tables, tables, [...items, ...pending], size)) };
    asked.current.push(body);
    addItem.mutate(body);
  }

  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const deleteItem = useMutation({
    mutationFn: (itemId: string) => api.deleteFloorItem(venueId, itemId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["floor-items", venueId] });
      setDeleting(null);
    },
    onError: (err) => {
      setDeleting(null);
      toast.error(errorMessage(err, t("setup.floor.deleteFailed")));
    },
  });

  const handlers = {
    onTableUpdate: (tableId: string, layout: { x?: number; y?: number; rotation?: number }) =>
      positionTable.mutate({ tableId, layout }),
    onItemUpdate: (itemId: string, layout: { x?: number; y?: number; rotation?: number; width?: number; height?: number }) =>
      updateItem.mutate({ itemId, layout }),
    onDeleteItem: (itemId: string) => {
      const item = items.find((i) => i.id === itemId);
      setDeleting({ id: itemId, name: item?.label || item?.type || "" });
    },
  };

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <CardTitle as="h3">{t("setup.floor.title")}</CardTitle>
          <CardDescription>{t("setup.floor.description")}</CardDescription>
        </div>
        <Select onValueChange={add}>
          <SelectTrigger className="w-full sm:w-[180px]" aria-label={t("setup.floor.addElement")}>
            <SelectValue placeholder={t("setup.floor.addElement")} />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(FLOOR_ITEM_TYPES).map(([type, cfg]) => (
              <SelectItem key={type} value={type}>
                {cfg.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="space-y-3">
        {zones.length > 1 && (
          <ZonePicker
            options={[null, ...zones].map((z) => ({ zone: z?.zone ?? null, total: (z?.tables ?? tables).length }))}
            selected={zone?.zone ?? null}
            onSelect={setZone}
          />
        )}
        {isPending || (zone && itemsPending) ? (
          <Loading><Skeleton className="h-[480px] w-full" /></Loading>
        ) : isError && !tablesData ? (
          <LoadError compact what={t("setup.tables.loadWhat")} error={error} retrying={isRefetching} onRetry={() => void refetch()} />
        ) : zone ? (
          <ZonePlan
            // Other tables are another picture: it is framed again, and so is it once the room's elements are read.
            key={JSON.stringify([zone.zone, zone.tables.map((x) => x.id).sort(), itemsData !== undefined])}
            tables={zone.tables}
            items={items}
            {...handlers}
          />
        ) : (
          <FloorCanvas key="all" tables={tables} items={items} mode="edit" {...handlers} />
        )}
      </CardContent>
      <ConfirmDialog
        open={deleting !== null}
        title={t("floor.edit.deleteTitle", { name: deleting?.name ?? "" })}
        description={t("floor.edit.deleteDescription")}
        confirmLabel={t("common.delete")}
        pending={deleteItem.isPending}
        onConfirm={() => deleting && deleteItem.mutate(deleting.id)}
        onClose={() => setDeleting(null)}
      />
    </Card>
  );
}
