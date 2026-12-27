import { Button } from "@/components/ui/button";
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
  "[--gap:max(1rem,calc(50dvh-16rem))] top-auto bottom-(--gap) max-h-[calc(100dvh-1rem-var(--gap))] translate-y-0 grid-rows-[minmax(0,1fr)_auto] overflow-hidden";

/**
 * Asks before an action that takes something away. Closing it, by button, Escape or outside click, does nothing. A touch
 * that comes before anybody can have read the question neither answers it nor closes it.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  keepLabel,
  instead,
  pending = false,
  steady = false,
  onConfirm,
  onClose,
  onCloseAutoFocus,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  keepLabel?: string;
  /** What the person more likely wanted. Last, where the hand goes first. */
  instead?: { label: string; onPick: () => void };
  pending?: boolean;
  /** For a description that changes while it is read: the buttons keep their place, so none lands under a finger aimed at the other. */
  steady?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const t = useT();
  const { question, answers } = useReadFirst();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent {...answers} onCloseAutoFocus={onCloseAutoFocus} className={cn(steady && STEADY)}>
        <DialogHeader ref={question} className={cn(steady && "-m-1 overflow-y-auto p-1")}>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div>{description}</div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {keepLabel ?? t("layout.confirm.keep")}
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={pending}>
            {confirmLabel}
          </Button>
          {instead && (
            <Button type="button" onClick={instead.onPick} disabled={pending}>
              {instead.label}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
