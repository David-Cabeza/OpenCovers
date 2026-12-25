import { errorMessage } from "@/lib/error-message";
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
import { useKeyedWrite } from "@/hooks/use-keyed-write";
import { api } from "@/lib/api";
import { CopyButton, McpSetup } from "./mcp-setup";

interface KeyFormValues {
  principal: string;
  role: "read" | "write";
}

export function CreateKeyDialog({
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
  const [generated, setGenerated] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<KeyFormValues>({ defaultValues: { principal: "", role: "write" } });

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    if (open) {
      reset({ principal: "", role: "write" });
      setGenerated(null);
    }
  }, [open, reset]);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["keys", venueId] });
  const create = useKeyedWrite<KeyFormValues, string>(open, {
    // The route takes no Idempotency-Key: the engine registers a key once by its value, so the value is what repeats.
    send: async ({ principal, role }, id) => {
      const key = `oc_${id.replace(/-/g, "")}`;
      await api.createVenueKey(venueId, { key, principal, role });
      return key;
    },
    what: ({ principal }) => principal,
    warn: (doubt, { principal }) => t(`setup.keys.unsure.${doubt}`, { name: principal }),
    where: () => t("setup.keys.title"),
    left: () => t("setup.keys.unsure.left"),
    // The key is shown once, in the dialog that made it.
    party: null,
    refresh,
    onSaved: (key, { principal }, { shown }) => {
      if (shown) setGenerated(key);
      else toast.error(t("setup.keys.unseen", { name: principal }));
    },
    onRefused: (err) => toast.error(errorMessage(err, t("setup.keys.createFailed"))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The key is shown once: a stray press outside must not take it away. Escape and the buttons still close. */}
      <DialogContent onInteractOutside={generated ? (event) => event.preventDefault() : undefined}>
        <DialogHeader>
          <DialogTitle>{t("setup.keys.dialogTitle")}</DialogTitle>
          <DialogDescription>{t("setup.keys.dialogDescription")}</DialogDescription>
        </DialogHeader>

        {generated ? (
          <div className="min-w-0 space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("setup.keys.copyNow")}
            </p>
            <div className="flex items-start gap-2">
              <code className="flex-1 break-all rounded-md bg-muted px-3 py-2 text-sm">
                {generated}
              </code>
              <CopyButton text={generated} label={t("setup.keys.copyLabel")} copiedMessage={t("setup.keys.copied")} />
            </div>
            <McpSetup venueId={venueId} apiKey={generated} />
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>{t("common.done")}</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit(create.send)} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="key-principal">{t("setup.keys.principal")}</Label>
              <Input
                id="key-principal"
                placeholder="my-agent" // i18n-ok
                {...register("principal", { required: t("setup.keys.principalRequired") })}
              />
              {errors.principal && (
                <p className="text-sm text-destructive">{errors.principal.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="key-role">{t("setup.keys.role")}</Label>
              <select
                id="key-role"
                {...register("role")}
                className="flex h-9 coarse:h-11 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="read">{t("setup.keys.roleRead")}</option>
                <option value="write">{t("setup.keys.roleWrite")}</option>
              </select>
              <p className="text-sm text-muted-foreground">
                {t("setup.keys.roleHelp")}
              </p>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={create.sending}>
                {create.sending ? t("setup.keys.creating") : t("setup.keys.create")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
