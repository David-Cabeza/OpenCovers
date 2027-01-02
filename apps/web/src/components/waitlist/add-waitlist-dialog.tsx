import { errorMessage } from "@/lib/error-message";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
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
import { useKeyedWrite } from "@/hooks/use-keyed-write";
import { useVenueTime } from "@/hooks/use-venues";
import { useT } from "@/i18n";
import { api } from "@/lib/api";

type AddWaitlistBody = Parameters<typeof api.addWaitlist>[1];

interface AddWaitlistValues {
  partySize: number;
  name: string;
  contact: string;
}

export function AddWaitlistDialog({
  venueId,
  open,
  onOpenChange,
}: {
  venueId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<AddWaitlistValues>({ defaultValues: { partySize: 2, name: "", contact: "" } });

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (open) reset({ partySize: 2, name: "", contact: "" });
  }, [open, reset]);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["waitlist", venueId] });
  const venueTime = useVenueTime(venueId);
  const what = (body: AddWaitlistBody, at: Date) =>
    [body.guest?.name, t("common.guests", { count: body.partySize }), venueTime(at)].filter(Boolean).join(" · ");
  const add = useKeyedWrite<AddWaitlistBody, unknown>(open, {
    send: (body, key) => api.addWaitlist(venueId, body, key),
    what,
    warn: (doubt, what) =>
      t(`unsure.${doubt}`, { what, button: t("waitlist.add.title"), where: t("unsure.waitlist") }),
    where: () => t("unsure.waitlist"),
    left: () => t("unsure.leftWaitlist"),
    party: ({ partySize, guest }) => ({ list: "waitlist", venueId, size: partySize, ...guest }),
    refresh,
    onSaved: (_saved, _body, { shown, told }) => {
      if (!told) toast.success(t("waitlist.add.added"));
      if (shown) onOpenChange(false);
    },
    onRefused: (err) => toast.error(errorMessage(err, t("waitlist.add.failed"))),
  });

  async function onSubmit(values: AddWaitlistValues) {
    // Closed, it still takes a press while it fades: the second tap of a double one.
    if (!open) return;
    await add.send({
      partySize: values.partySize,
      guest: {
        name: values.name || undefined,
        contact: values.contact || undefined,
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("waitlist.add.title")}</DialogTitle>
          <DialogDescription>
            {t("waitlist.add.description")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <fieldset disabled={add.sending} className="min-w-0 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="wl-party">{t("waitlist.add.partySize")}</Label>
              <Input
                id="wl-party"
                type="number"
                min={1}
                {...register("partySize", {
                  required: t("waitlist.add.partySizeRequired"),
                  valueAsNumber: true,
                  min: { value: 1, message: t("waitlist.add.partySizeMin") },
                })}
              />
              {errors.partySize && (
                <p className="text-sm text-destructive">{errors.partySize.message}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="wl-name">{t("waitlist.add.name")}</Label>
                <Input id="wl-name" placeholder={t("waitlist.add.namePlaceholder")} {...register("name")} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="wl-contact">{t("waitlist.add.contact")}</Label>
                <Input
                  id="wl-contact"
                  placeholder={t("reservation.contact.placeholder")}
                  {...register("contact")}
                />
              </div>
            </div>
          </fieldset>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={add.sending}>
              {add.sending ? t("waitlist.add.adding") : t("waitlist.add.title")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
