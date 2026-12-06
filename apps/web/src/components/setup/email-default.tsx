import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useT, type MessageKey } from "@/i18n";
import { api, type EmailChoice, type EmailDefaultMissing, type VenueConfig } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";

const CHOICES: EmailChoice[] = ["on", "off", "default"];

/** Where each missing item is fixed. */
const WHERE: Record<EmailDefaultMissing, MessageKey> = {
  sender: "setup.emailDefault.missing.sender",
  controllerName: "setup.emailDefault.missing.controllerName",
  controllerContact: "setup.emailDefault.missing.controllerContact",
  privacyNoticeUrl: "setup.emailDefault.missing.privacyNoticeUrl",
  confirmation: "setup.emailDefault.missing.confirmation",
};

/** The three-way choice for guest email. It is part of the form: Save sends it with the other fields. */
export function EmailChoiceField({
  value,
  onChange,
}: {
  value: EmailChoice;
  onChange: (choice: EmailChoice) => void;
}) {
  const t = useT();
  return (
    <fieldset className="space-y-2 rounded-xl border p-4">
      <legend className="px-1 text-sm font-medium">{t("setup.emailDefault.choice")}</legend>
      <p className="text-sm text-muted-foreground">{t("setup.venue.confirmationsDescription")}</p>
      {CHOICES.map((choice) => (
        <label key={choice} className="flex items-start gap-3 py-1 text-sm coarse:min-h-11">
          <input
            type="radio"
            name="notifications-choice"
            value={choice}
            checked={value === choice}
            onChange={() => onChange(choice)}
            className="mt-0.5 size-4 accent-primary"
          />
          <span>{t(`setup.emailDefault.choice.${choice}`)}</span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * Where guest email stands for the saved config, and the way to confirm the sender and identity. `unsaved` is true
 * while the form holds a change to the choice or to the sender, because the digest depends on what is stored.
 */
export function EmailDefaultCard({
  config,
  venueId,
  isAdmin,
  unsaved,
  sandbox,
  showSandbox,
  disabled,
}: {
  config: VenueConfig;
  venueId: string;
  isAdmin: boolean;
  unsaved: boolean;
  sandbox: boolean;
  /** Say the demo line here, because no other notice does. */
  showSandbox: boolean;
  disabled: boolean;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const state = config.emailDefault;
  const confirm = useMutation({
    mutationFn: (digest: string) => api.confirmEmailIdentity(venueId, digest),
    onSuccess: (next) => {
      queryClient.setQueryData(["config", venueId], next);
      toast.success(t("setup.emailDefault.confirmed"));
    },
    onError: (err) => {
      // The values moved under the person: read them again, and do not send the old digest a second time.
      void queryClient.invalidateQueries({ queryKey: ["config", venueId] });
      toast.error(errorMessage(err, t("setup.emailDefault.confirmFailed")));
    },
  });
  if (!state) return null;

  const missing = state.missing;
  const canConfirm = isAdmin && missing.length === 1 && missing[0] === "confirmation";
  return (
    <section aria-labelledby="email-default-title" className="space-y-3 rounded-xl border p-4">
      <h5 id="email-default-title" className="text-sm font-medium">
        {t("setup.emailDefault.title")}
      </h5>
      {sandbox ? (
        showSandbox && <p className="text-sm">{t("setup.mail.demo")}</p>
      ) : (
        <p className="text-sm">
          {t(config.notificationsEnabled ? "setup.emailDefault.sending" : "setup.emailDefault.notSending")}
        </p>
      )}
      {state.confirmedAt && (
        <p className="text-sm text-muted-foreground">
          {t("setup.emailDefault.confirmedAt", { when: new Date(state.confirmedAt).toLocaleString() })}
        </p>
      )}
      {missing.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("setup.emailDefault.missingTitle")}</p>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {missing.map((item) => (
              <li key={item}>{t(WHERE[item])}</li>
            ))}
          </ul>
        </div>
      )}
      {canConfirm ? (
        <div className="space-y-2">
          <p className="text-sm">
            {t("setup.emailDefault.values", { from: config.fromEmail || t("setup.emailDefault.fromInstallation") })}
          </p>
          <p className="text-sm">{t("setup.emailDefault.confirmMeaning")}</p>
          <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
            {t("setup.emailDefault.confirmWarning")}
          </p>
          {unsaved && <p className="text-sm text-muted-foreground">{t("setup.emailDefault.saveFirst")}</p>}
          <Button
            type="button"
            size="sm"
            disabled={confirm.isPending || disabled || unsaved}
            onClick={() => confirm.mutate(state.digest)}
          >
            {confirm.isPending ? t("common.saving") : t("setup.emailDefault.confirm")}
          </Button>
        </div>
      ) : (
        !isAdmin &&
        missing.includes("confirmation") && (
          <p className="text-sm text-muted-foreground">{t("setup.emailDefault.adminConfirms")}</p>
        )
      )}
    </section>
  );
}
