import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { forgetTour } from "@/lib/demo";
import { resetDemo, type ResetOutcome } from "@/lib/demo-reset";
import { loadPage } from "@/lib/load-page";
import { useUiStore } from "@/stores/ui-store";
import { t as translate, useT } from "@/i18n";

/** Marks the address of the page loaded after a reset, so that page can say what happened. */
const ARRIVED = "reset";

type Failure = Extract<ResetOutcome, { kind: "failed" }>;

/** "Reset my demo" (ADR-0022, decision 5). Offered to the owner while their sandbox is the venue on screen. */
export function DemoReset({ venueId }: { venueId: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const selected = useUiStore((s) => s.venueId);
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);

  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(ARRIVED)) return;
    url.searchParams.delete(ARRIVED);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    toast.success(translate("demo.reset.done"));
  }, []);

  // The buttons were disabled while it ran, which drops the focus, so it goes to what there is to read.
  // biome-ignore lint/plugin/no-effects: ADR-0050 baseline: rework this and delete the comment
    useEffect(() => {
    if (failure) failureRef.current?.focus();
  }, [failure]);

  async function reset() {
    setRunning(true);
    setFailure(null);
    const outcome = await resetDemo(venueId);
    if (outcome.kind === "failed") {
      setFailure(outcome);
      setRunning(false);
      return;
    }
    forgetTour(venueId);
    // Cleared before the new venue is chosen: against the old list of venues the dashboard would choose another one.
    queryClient.clear();
    useUiStore.getState().setVenue(outcome.venueId);
    // A new page, so no screen, draft or booking key of the old venue is left, nor the day and screen in its address.
    loadPage(`/?${ARRIVED}`);
  }

  // Kept while the dialog is open, should the venue on screen change under it.
  if (selected !== venueId && !open) return null;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setFailure(null);
          setOpen(true);
        }}
        className="inline-flex items-center rounded-sm text-foreground/70 underline underline-offset-2 hover:text-destructive coarse:min-h-11"
      >
        {t("demo.reset.action")}
      </button>
      <ConfirmDialog
        open={open}
        title={t("demo.reset.title")}
        description={
          <div className="space-y-3">
            <p>{t("demo.reset.lead")}</p>
            <p>{t("demo.reset.lost")}</p>
            <p>{t("demo.reset.limited")}</p>
            {/* In the page before it has text, or a screen reader may not announce it. */}
            <p role="status" className={running ? undefined : "sr-only"}>
              {running ? t("demo.reset.running") : null}
            </p>
            {failure && (
              <p ref={failureRef} role="alert" tabIndex={-1} className="font-medium text-destructive outline-none">
                {t(failure.message, failure.params)}
              </p>
            )}
          </div>
        }
        confirmLabel={t("demo.reset.confirm")}
        // After an attempt the demo may be gone already, so the button promises nothing about keeping it.
        keepLabel={failure ? t("common.close") : t("demo.reset.keep")}
        pending={running}
        onConfirm={() => void reset()}
        // While it runs the dialog stays, so nothing can be saved to the restaurant being replaced.
        onClose={() => {
          if (!running) setOpen(false);
        }}
      />
    </>
  );
}
