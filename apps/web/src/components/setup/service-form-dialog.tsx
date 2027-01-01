import { errorMessage, isApiError, isUnknownOutcome, writeErrorMessage } from "@/lib/error-message";
import { useT } from "@/i18n";
import { useEffect, useState } from "react";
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
import { api, type Service } from "@/lib/api";
import { ALL_WEEKDAYS, WEEKDAYS } from "@/lib/weekdays";
import { atMost } from "./form-parts";

interface ServiceFormValues {
  name: string;
  openStart: string;
  openEnd: string;
}

interface ServiceFormDialogProps {
  venueId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: Service | null;
}

export function ServiceFormDialog({
  venueId,
  open,
  onOpenChange,
  initial,
}: ServiceFormDialogProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const editing = Boolean(initial);
  const [days, setDays] = useState<number[]>(ALL_WEEKDAYS);
  const [daysError, setDaysError] = useState(false);
  const [nameTaken, setNameTaken] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ServiceFormValues>();

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (open) {
      setDays(initial?.days?.length ? initial.days : ALL_WEEKDAYS);
      setDaysError(false);
      setNameTaken(false);
      reset({
        name: initial?.name ?? "",
        openStart: initial?.openStart ?? "12:00",
        openEnd: initial?.openEnd ?? "16:00",
      });
    }
  }, [open, initial, reset]);

  function toggleDay(day: number, on: boolean) {
    setDaysError(false);
    setDays((current) =>
      on ? [...new Set([...current, day])].sort((a, b) => a - b) : current.filter((d) => d !== day),
    );
  }

  async function onSubmit(values: ServiceFormValues) {
    if (days.length === 0) {
      setDaysError(true);
      return;
    }
    try {
      await api.upsertService(venueId, {
        name: editing ? (initial as Service).name : values.name,
        openStart: values.openStart,
        openEnd: values.openEnd,
        days,
        ...(!editing && { createOnly: true }),
      });
      await queryClient.invalidateQueries({ queryKey: ["services", venueId] });
      await queryClient.invalidateQueries({ queryKey: ["availability", venueId] });
      toast.success(editing ? t("setup.service.updated") : t("setup.service.added"));
      onOpenChange(false);
    } catch (err) {
      if (isApiError(err, "already_exists")) {
        // The one that holds the name may not be in the list on screen yet.
        void queryClient.invalidateQueries({ queryKey: ["services", venueId] });
        setNameTaken(true);
        return;
      }
      // An edit can be sent again. An add that was saved is refused the second time, so it is not called a failure.
      if (!editing && isUnknownOutcome(err)) void queryClient.invalidateQueries({ queryKey: ["services", venueId] });
      const message = editing ? errorMessage : writeErrorMessage;
      toast.error(message(err, t("setup.service.saveFailed")));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? t("setup.service.editTitle") : t("setup.service.addTitle")}</DialogTitle>
          <DialogDescription>
            {editing ? t("setup.service.editDescription") : t("setup.service.addDescription")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="service-name">{t("setup.form.name")}</Label>
            <Input
              id="service-name"
              placeholder={t("setup.service.namePlaceholder")}
              disabled={editing}
              {...(nameTaken && { "aria-invalid": true, "aria-describedby": "service-name-taken" })}
              // A stored name cannot be edited here, so only a new one is held to the API's bound.
              {...register("name", {
                required: t("setup.form.nameRequired"),
                validate: editing ? undefined : atMost(200, t("setup.service.nameMax", { max: 200 })),
                onChange: () => setNameTaken(false),
              })}
            />
            {errors.name && (
              <p className="text-sm text-destructive">{errors.name.message}</p>
            )}
            {nameTaken && (
              <p id="service-name-taken" role="alert" className="text-sm text-destructive">
                {t("setup.service.nameTaken")}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="service-open">{t("setup.service.opens")}</Label>
              <Input
                id="service-open"
                type="time"
                {...register("openStart", { required: t("setup.service.openRequired") })}
              />
              {errors.openStart && (
                <p className="text-sm text-destructive">{errors.openStart.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="service-close">{t("setup.service.closes")}</Label>
              <Input
                id="service-close"
                type="time"
                {...register("openEnd", { required: t("setup.service.closeRequired") })}
              />
              {errors.openEnd && (
                <p className="text-sm text-destructive">{errors.openEnd.message}</p>
              )}
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("setup.service.days")}</legend>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((d) => (
                <label
                  key={d.value}
                  className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm has-[:checked]:bg-primary has-[:checked]:text-primary-foreground"
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    aria-label={d.long}
                    checked={days.includes(d.value)}
                    onChange={(e) => toggleDay(d.value, e.target.checked)}
                  />
                  {d.short}
                </label>
              ))}
            </div>
            {daysError && (
              <p role="alert" className="text-sm text-destructive">
                {t("setup.service.daysRequired")}
              </p>
            )}
          </fieldset>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? t("common.saving") : editing ? t("setup.form.saveChanges") : t("setup.services.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
