import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { isRefusal, isUnknownOutcome } from "@/lib/error-message";

/**
 * The write of a dialog, under one `Idempotency-Key` for each payload while the dialog stays open: the same details
 * sent again after a lost answer replay the first write, and changed details are a new one. A key is dropped only when
 * its write succeeds, because an ended session or a rate limit answers before the engine looks at the key.
 * Closing the dialog drops them all: the same details typed again may well be another party.
 *
 * A write that may have been saved says `unsure`, in a message that outlives the dialog and goes away once the same
 * write is confirmed or refused. The error is thrown all the same.
 */
export function useKeyedWrite<P, T>(open: boolean, unsure: string, send: (payload: P, key: string) => Promise<T>) {
  const attempts = useRef(new Map<string, { key: string; toastId: string }>());
  useEffect(() => {
    attempts.current = new Map();
  }, [open]);

  return async (payload: P): Promise<T> => {
    const mine = attempts.current;
    const details = JSON.stringify(payload);
    const attempt = mine.get(details) ?? { key: crypto.randomUUID(), toastId: crypto.randomUUID() };
    mine.set(details, attempt);
    try {
      const saved = await send(payload, attempt.key);
      mine.delete(details);
      toast.dismiss(attempt.toastId);
      return saved;
    } catch (err) {
      // At the left, because on a tablet the usual corner covers the button that sends it again.
      if (isUnknownOutcome(err)) toast.error(unsure, { id: attempt.toastId, position: "bottom-left" });
      else if (isRefusal(err)) toast.dismiss(attempt.toastId);
      throw err;
    }
  };
}
