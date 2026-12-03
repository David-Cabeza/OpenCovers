import { useT, type MessageKey } from "@/i18n";
import type { VenueConfig } from "@/lib/api";

export interface MailAccount {
  state: "venue" | "instance" | "off" | "unavailable";
  /** The key comes from one side and the sender address from the other. */
  mix?: "venueKeyWithoutFrom" | "instanceWithVenueFrom";
  sandbox: boolean;
}

/** Whose account the saved config sends from. Null when the instance does not say (C112). */
export function mailAccountOf(config: VenueConfig, sandbox: boolean): MailAccount | null {
  const { mailSender, notificationsEnabled, fromEmail } = config;
  if (config.capabilities?.reportsMailSender !== true || !mailSender) return null;
  if (mailSender === "none") return { state: notificationsEnabled ? "unavailable" : "off", sandbox };
  // A sandbox ignores the venue's stored address, so there is nothing to mix (ADR-0022).
  if (sandbox) return { state: mailSender, sandbox };
  if (mailSender === "venue" && !fromEmail) return { state: mailSender, mix: "venueKeyWithoutFrom", sandbox };
  if (mailSender === "instance" && fromEmail) return { state: mailSender, mix: "instanceWithVenueFrom", sandbox };
  return { state: mailSender, sandbox };
}

function stateText({ state, sandbox }: MailAccount): MessageKey {
  if (state === "unavailable" && sandbox) return "setup.mail.unavailableDemo";
  return `setup.mail.${state}`;
}

export function MailAccountNotice({ account }: { account: MailAccount }) {
  const t = useT();
  return (
    <section aria-labelledby="mail-account-title" className="space-y-2 rounded-xl border p-4">
      <h5 id="mail-account-title" className="text-sm font-medium">
        {t("setup.mail.title")}
      </h5>
      <p className="text-sm">{t(stateText(account))}</p>
      {account.sandbox && <p className="text-sm text-muted-foreground">{t("setup.mail.demo")}</p>}
      {account.mix && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">{t(`setup.mail.${account.mix}`)}</p>
      )}
    </section>
  );
}
