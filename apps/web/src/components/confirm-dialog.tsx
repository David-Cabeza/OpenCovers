import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useReadFirst } from "@/hooks/use-read-first";
import { useT } from "@/i18n";
import { cn } from "cn";
import type { ReactNode } from "react";

/** Held by its bottom edge, near the middle of the screen. What does not fit scrolls above the buttons. */
const STEADY =
  "[--gap:max(1rem,calc(50dvh-16rem),var(--toast-clear,0px))] top-auto bottom-(--gap) max-h-[calc(100dvh-1rem-var(--gap))] translate-y-0 grid-rows-[minmax(0,1fr)_auto] overflow-hidden";

/**
 * Asks before an action that takes something away or moves it. Closing it, by cross, Escape or outside click, does
 * nothing. A touch that comes before anybody can have read the question neither answers it nor closes it.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  details,
  confirmLabel,
  confirmVariant = "destructive",
  keepLabel,
  instead,
  pending = false,
  unready = false,
  steady = false,
  over = false,
  before,
  onBack,
  onConfirm,
  onClose,
  onCloseAutoFocus,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  /** Read before answering, and not part of what a screen reader gets as the description. */
  details?: ReactNode;
  confirmLabel: string;
  confirmVariant?: "destructive" | "default";
  keepLabel?: string;
  /** What the person more likely wanted. Last, where the hand goes first. */
  instead?: { label: string; onPick: () => void };
  pending?: boolean;
  /** What the answer acts on has not been read yet, so it cannot be confirmed. */
  unready?: boolean;
  /** For a description that changes while it is read: the buttons keep their place, so none lands under a finger aimed at the other. */
  steady?: boolean;
  /** There is nothing left to confirm, and the text now says why. Only "keep" is left, where it was. */
  over?: boolean;
  /** A step of the same dialog that comes before the question. While it is given, nothing is asked. */
  before?: ReactNode;
  /** "Keep" goes back to that step and does not close. It takes the focus: what was pressed to get here is gone. */
  onBack?: () => void;
  onConfirm: () => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useT();
  const { question, answers } = useReadFirst();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent {...answers} onCloseAutoFocus={onCloseAutoFocus} className={cn("grid-cols-[minmax(0,1fr)]", steady && STEADY)}>
        {before ?? (
          <>
            <DialogHeader ref={question} role={over ? "alert" : undefined} className={cn(steady && "-m-1 overflow-y-auto p-1")}>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription asChild>
                <div>{description}</div>
              </DialogDescription>
              {details && <div className="pt-2 text-sm">{details}</div>}
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" autoFocus={onBack !== undefined} onClick={onBack ?? onClose} disabled={pending}>
                {keepLabel ?? t("layout.confirm.keep")}
              </Button>
              {over ? (
                // Its place stays empty: "keep" must not come under a finger aimed at it.
                <span aria-hidden="true" className={cn(buttonVariants({ variant: confirmVariant }), "invisible")}>
                  {confirmLabel}
                </span>
              ) : (
                <Button type="button" variant={confirmVariant} onClick={onConfirm} disabled={pending || unready}>
                  {confirmLabel}
                </Button>
              )}
              {instead && (
                <Button type="button" onClick={instead.onPick} disabled={pending}>
                  {instead.label}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
