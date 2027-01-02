import { errorMessage } from "@/lib/error-message";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConsentSelect } from "@/components/reservation/consent-select";
import { DietaryFields, useDietaryForm } from "@/components/dietary/dietary-fields";
import { useCanRecordDietary } from "@/hooks/use-can-record-dietary";
import { useKeyedWrite } from "@/hooks/use-keyed-write";
import { useTablesText } from "@/hooks/use-tables";
import { useVenueTime } from "@/hooks/use-venues";
import { useT } from "@/i18n";
import { api, type Consent, type Reservation } from "@/lib/api";

type WalkInBody = Parameters<typeof api.walkIn>[1];

interface WalkInValues {
  partySize: number;
  name: string;
  contact: string;
  consent: Consent;
}

export function WalkInDialog({
  venueId,
  open,
  onOpenChange,
  tableId,
  tableName,
}: {
  venueId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tableId?: string;
  tableName?: string;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<WalkInValues>({ defaultValues: { partySize: 2, name: "", contact: "", consent: "unknown" } });

  const canRecordDietary = useCanRecordDietary(venueId);
  const dietary = useDietaryForm();
  const resetDietary = dietary.reset;

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (!open) return;
    reset({ partySize: 2, name: "", contact: "", consent: "unknown" });
    resetDietary();
  }, [open, reset, resetDietary]);

  // Not waited for: a guest who is seated is done, however long the agenda takes to read again.
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["agenda", venueId] });
    void queryClient.invalidateQueries({ queryKey: ["availability", venueId] });
    void queryClient.invalidateQueries({ queryKey: ["floor", venueId] });
  };

  const tablesText = useTablesText(venueId);
  const venueTime = useVenueTime(venueId);
  const what = (body: WalkInBody, at: Date, saved?: Reservation) =>
    [
      body.guest?.name,
      t("common.guests", { count: body.partySize }),
      saved?.time ?? venueTime(at),
      saved ? tablesText(saved.tables) : tableName && `${t("reservation.tables")}: ${tableName}`,
    ]
      .filter(Boolean)
      .join(" · ");
  const seat = useKeyedWrite<WalkInBody, Reservation>(open, {
    send: (body, key) => api.walkIn(venueId, body, key),
    what,
    warn: (doubt, what) =>
      t(`unsure.${doubt}`, { what, button: t("reservation.walkIn.seat"), where: t("unsure.agenda") }),
    where: () => t("unsure.agenda"),
    left: () => t("unsure.leftBooking"),
    party: ({ partySize, guest }) => ({ list: "bookings", venueId, size: partySize, name: guest?.name, contact: guest?.contact }),
    cancelled: (saved) => saved.status === "cancelled",
    refresh,
    onSaved: (_saved, _body, { shown, told }) => {
      if (!told) toast.success(t("reservation.walkIn.done"));
      if (shown) onOpenChange(false);
    },
    onRefused: (err) => toast.error(errorMessage(err, t("reservation.walkIn.failed"))),
  });

  async function onSubmit(values: WalkInValues) {
    // Closed, it still takes a press while it fades: the second tap of a double one.
    if (!open) return;
    const recorded = canRecordDietary ? dietary.take() : {};
    if (!recorded) return;
    await seat.send({
      partySize: values.partySize,
      tables: tableId ? [tableId] : undefined,
      guest: {
        name: values.name || undefined,
        contact: values.contact || undefined,
        consent: values.consent,
      },
      dietary: recorded.dietary ?? undefined,
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tableName ? t("reservation.walkIn.titleAtTable", { table: tableName }) : t("reservation.walkIn.title")}</DialogTitle>
          <DialogDescription>
            {tableName
              ? t("reservation.walkIn.descriptionAtTable", { table: tableName })
              : t("reservation.walkIn.description")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <fieldset disabled={seat.sending} className="min-w-0 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="walkin-party">{t("reservation.partySize")}</Label>
              <Input
                id="walkin-party"
                type="number"
                min={1}
                {...register("partySize", {
                  required: t("reservation.partySizeRequired"),
                  valueAsNumber: true,
                  min: { value: 1, message: t("reservation.atLeastOne") },
                })}
              />
              {errors.partySize && (
                <p className="text-sm text-destructive">{errors.partySize.message}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="walkin-name">{t("reservation.guestName")}</Label>
                <Input id="walkin-name" placeholder={t("reservation.guestNamePlaceholder")} {...register("name")} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="walkin-contact">{t("reservation.contact")}</Label>
                <Input
                  id="walkin-contact"
                  placeholder={t("reservation.contact.placeholder")}
                  {...register("contact")}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="walkin-consent">{t("reservation.contactConsent")}</Label>
              <Controller
                name="consent"
                control={control}
                render={({ field }) => (
                  <ConsentSelect id="walkin-consent" value={field.value} onChange={field.onChange} />
                )}
              />
            </div>

            {canRecordDietary && <DietaryFields form={dietary} />}
          </fieldset>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={seat.sending}>
              {seat.sending ? t("reservation.walkIn.seating") : t("reservation.walkIn.seat")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
