import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";

/** Says that the venue's day change could not be read, so booking and moving wait, and offers to read it again. */
export function DayChangeUnknown({ onRetry, className }: { onRetry: () => void; className?: string }) {
  const t = useT();
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-destructive bg-danger-soft px-3 py-2 text-sm",
        className,
      )}
    >
      <p className="min-w-0 flex-1 basis-60">{t("dates.dayChangeUnknown")}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {t("dates.readAgain")}
      </Button>
    </div>
  );
}
