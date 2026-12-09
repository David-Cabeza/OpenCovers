import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { api, type Role } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { logoFileProblem, type LogoUpload, type OnlineBooking, type VenueLogo } from "@/lib/online-booking";

const kilobytes = (bytes: number) => Math.ceil(bytes / 1024);

/**
 * The venue's uploaded logo (ADR-0042): its preview, and for an admin the upload, the replacement and the removal.
 * Each action is sent at once, apart from the Save of the form around it.
 */
export function VenueLogoSection({
  venueId,
  logo,
  limits,
  role,
}: {
  venueId: string;
  logo: VenueLogo | null;
  limits: LogoUpload;
  /** Undefined while the venue list loads: then neither the controls nor the read-only line show. */
  role: Role | undefined;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);

  const store = (next: VenueLogo | null) =>
    queryClient.setQueryData<OnlineBooking>(["online-booking", venueId], (old) => old && { ...old, logo: next });

  const upload = useMutation({
    mutationFn: (file: File) => api.uploadLogo(venueId, file),
    onMutate: () => setStatus(t("onlinebooking.logoUpload.uploading")),
    onSuccess: ({ logo: next }) => {
      store(next);
      setStatus(t("onlinebooking.logoUpload.uploaded"));
    },
    onError: (err) => {
      setStatus("");
      setProblem(errorMessage(err, t("onlinebooking.logoUpload.uploadFailed")));
    },
  });

  const remove = useMutation({
    mutationFn: () => api.deleteLogo(venueId),
    onMutate: () => setStatus(t("onlinebooking.logoUpload.removing")),
    onSuccess: () => {
      store(null);
      setConfirmRemove(false);
      setStatus(t("onlinebooking.logoUpload.removed"));
    },
    onError: (err) => {
      setConfirmRemove(false);
      setStatus("");
      setProblem(errorMessage(err, t("onlinebooking.logoUpload.removeFailed")));
    },
  });

  const busy = checking || upload.isPending || remove.isPending;

  async function pick(file: File | undefined) {
    // Cleared, so choosing the same file again after a fix still fires a change.
    if (input.current) input.current.value = "";
    if (!file) return;
    setProblem(null);
    setStatus("");
    setChecking(true);
    const refusal = await logoFileProblem(file, limits);
    setChecking(false);
    if (refusal) setProblem(refusal);
    else upload.mutate(file);
  }

  const isAdmin = role === "admin";
  const canUpload = isAdmin && limits.uploadAvailable;
  const reason = limits.unavailableReason;
  return (
    <section aria-labelledby="ob-logo-upload-title" className="space-y-3 rounded-lg border p-3">
      <div className="space-y-1">
        <h5 id="ob-logo-upload-title" className="text-sm font-medium">
          {t("onlinebooking.logoUpload.title")}
        </h5>
        <p className="text-sm text-muted-foreground">{t("onlinebooking.logoUpload.where")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-24 w-40 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40 p-2 text-center text-xs text-muted-foreground">
          {!logo ? (
            t("onlinebooking.logoUpload.none")
          ) : logo.url && broken !== logo.url ? (
            <img
              src={logo.url}
              alt={t("onlinebooking.logoUpload.alt")}
              width={logo.width}
              height={logo.height}
              className="max-h-full max-w-full object-contain"
              onError={() => setBroken(logo.url)}
            />
          ) : (
            t("onlinebooking.logoUpload.noPreview")
          )}
        </div>
        {logo && (
          <p className="text-sm tabular-nums">
            {t("onlinebooking.logoUpload.size", {
              width: logo.width,
              height: logo.height,
              kb: kilobytes(logo.byteSize),
            })}
          </p>
        )}
      </div>

      {!isAdmin ? (
        role && <p className="text-sm text-muted-foreground">{t("onlinebooking.logoUpload.readOnly")}</p>
      ) : (
        <>
          {canUpload ? (
            <p className="text-sm text-muted-foreground">
              {t("onlinebooking.logoUpload.limits", {
                kb: kilobytes(limits.maxBytes),
                min: limits.minPixels,
                max: limits.maxPixels,
              })}
            </p>
          ) : (
            reason && (
              <p className="text-sm">
                {t(
                  reason === "demo" && !logo
                    ? "onlinebooking.logoUpload.reason.demoNoLogo"
                    : `onlinebooking.logoUpload.reason.${reason}`,
                )}
              </p>
            )
          )}
          <div className="flex flex-wrap gap-2">
            {canUpload && (
              <>
                <input
                  ref={input}
                  type="file"
                  accept={limits.types.join(",")}
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  data-testid="logo-file"
                  onChange={(e) => void pick(e.target.files?.[0])}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  aria-describedby={problem ? "ob-logo-upload-error" : undefined}
                  onClick={() => input.current?.click()}
                >
                  {t(logo ? "onlinebooking.logoUpload.replace" : "onlinebooking.logoUpload.upload")}
                </Button>
              </>
            )}
            {/* The demo keeps its template's logo: a visitor who removed it could not upload another. */}
            {logo && reason !== "demo" && (
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setConfirmRemove(true)}>
                {t("onlinebooking.logoUpload.remove")}
              </Button>
            )}
            {/* Always in the page, so a screen reader hears each change of the line. */}
            <p aria-live="polite" className="self-center text-sm text-muted-foreground">
              {status}
            </p>
          </div>
          {problem && (
            <p id="ob-logo-upload-error" role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          {canUpload && limits.reportContact && (
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {t("onlinebooking.logoUpload.report", { contact: limits.reportContact })}
            </p>
          )}
        </>
      )}
      <ConfirmDialog
        open={confirmRemove}
        title={t("onlinebooking.logoUpload.confirmTitle")}
        description={t("onlinebooking.logoUpload.confirmDescription")}
        confirmLabel={t("onlinebooking.logoUpload.remove")}
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onClose={() => setConfirmRemove(false)}
      />
    </section>
  );
}
