import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import { errorMessage, isApiError } from "@/lib/error-message";

function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Not at once: some browsers read the address after the click returns.
  // biome-ignore lint/plugin/no-timers: ADR-0050 baseline: rework this and delete the comment
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Takes everything the venue holds away as one file (C137, ADR-0047). Shown to admins, the only ones the engine lets. */
export function ExportCard({ venueId }: { venueId: string }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const download = useMutation({
    mutationFn: () => api.exportVenue(venueId),
    onSuccess: ({ file, name }) => {
      save(file, name);
      toast.success(t("setup.export.done"));
    },
    onError: (err) => {
      const message = isApiError(err, "venue_busy")
        ? t("setup.export.busy")
        : isApiError(err, "rate_limited")
          ? t("setup.export.limit")
          : isApiError(err, "export_incomplete")
            ? t("setup.export.incomplete")
            : errorMessage(err, t("setup.export.failed"));
      toast.error(message, { duration: 10_000 });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h3">{t("setup.export.title")}</CardTitle>
        <CardDescription>{t("setup.export.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" disabled={download.isPending} onClick={() => setAsking(true)}>
          <DownloadIcon className="size-4" aria-hidden="true" />
          {t(download.isPending ? "setup.export.working" : "setup.export.button")}
        </Button>
      </CardContent>
      <ConfirmDialog
        open={asking}
        title={t("setup.export.confirm.title")}
        description={t("setup.export.confirm.body")}
        confirmLabel={t("setup.export.confirm.action")}
        keepLabel={t("setup.export.cancel")}
        onConfirm={() => {
          setAsking(false);
          download.mutate();
        }}
        onClose={() => setAsking(false)}
      />
    </Card>
  );
}
