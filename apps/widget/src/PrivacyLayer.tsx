import { useId, type ReactNode } from "react";
import type { PublicConfig } from "./api";
import type { Translate } from "./messages";
import { noticeHref } from "./theme";

/**
 * The first layer of data protection information, on a form before it sends a guest's details (ADR-0036). The
 * controller and the link are the venue's. The purpose and the rights are catalog text that states what the engine
 * does, and names no legal basis. A part the engine does not send is left out, never filled in. The right to object
 * has a box of its own, because GDPR article 21.4 asks for it apart from any other information.
 */
export function PrivacyLayer(props: {
  t: Translate;
  config: Pick<PublicConfig, "controller" | "privacyNoticeUrl">;
  purpose: "privacy.purposeBooking" | "privacy.purposeWaitlist";
}) {
  const { t, config, purpose } = props;
  const heading = useId();
  const objection = useId();
  const { controller } = config;
  const href = noticeHref(config.privacyNoticeUrl);
  return (
    <>
      <section aria-labelledby={heading} className="space-y-2 rounded-oc border border-border bg-surface p-3 text-sm">
        <h2 id={heading} className="font-semibold">
          {t("privacy.title")}
        </h2>
        <dl className="space-y-2 [overflow-wrap:anywhere]">
          {controller && <Entry term={t("privacy.controller")}>{controller.name}</Entry>}
          {controller?.contact && <Entry term={t("privacy.contact")}>{controller.contact}</Entry>}
          <Entry term={t("privacy.purpose")}>{t(purpose)}</Entry>
          <Entry term={t("privacy.rights")}>{t("privacy.rightsBody")}</Entry>
          {href && (
            <Entry term={t("privacy.more")}>
              <a href={href} target="_blank" rel="noopener noreferrer" className="-mb-2 inline-block min-h-11 py-3 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                {t("notice.privacy")}
              </a>
            </Entry>
          )}
        </dl>
      </section>
      <section aria-labelledby={objection} className="space-y-1 rounded-oc border-2 border-text p-3 text-sm">
        <h2 id={objection} className="font-semibold">
          {t("privacy.objectionTitle")}
        </h2>
        <p>{t("privacy.objectionBody")}</p>
      </section>
    </>
  );
}

function Entry({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}
