import { useCallback, useRef, type MouseEvent, type PointerEvent } from "react";

/** Longer than the pause of a double tap, and less than anybody takes to read a question and reach for its answer. */
const READ_MS = 500;

/** Now, by the clock that events carry. */
const eventNow = () => new Event("now").timeStamp;

/**
 * Keeps a touch from answering a question that has only just come, or only just changed: the second tap of a double tap
 * lands on whatever opened under it. `question` is the ref of its text, and `answers` goes on what holds the answers.
 * A keyboard and a screen reader answer when they like, and so does a mouse, except with the second click of a double one.
 */
export function useReadFirst() {
  const asked = useRef<{ at: number; text: HTMLElement | null }>({ at: 0, text: null });
  const press = useRef<{ at: number; pointerType: string } | null>(null);

  const question = useCallback((text: HTMLElement | null) => {
    if (!text) return;
    const ask = () => {
      asked.current = { at: eventNow(), text };
    };
    ask();
    const observer = new MutationObserver(ask);
    observer.observe(text, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  const tooSoon = (at: number) => at - asked.current.at < READ_MS;

  return {
    question,
    answers: {
      onPointerDownCapture: (event: PointerEvent) => {
        press.current = { at: event.timeStamp, pointerType: event.pointerType };
      },
      onClickCapture: (event: MouseEvent) => {
        // A key, or a program that reads the screen.
        if (event.detail === 0) return;
        // A button of the text itself, as the one that counts again, answers nothing.
        if (asked.current.text?.contains(event.target as Node)) return;
        // A finger that was already down when the question came has pressed nothing here.
        const { at, pointerType } = press.current ?? { at: event.timeStamp, pointerType: "touch" };
        press.current = null;
        if (!tooSoon(at) || (pointerType === "mouse" && event.detail === 1)) return;
        event.preventDefault();
        event.stopPropagation();
      },
      onPointerDownOutside: (event: CustomEvent<{ originalEvent: globalThis.PointerEvent }>) => {
        const { timeStamp, pointerType } = event.detail.originalEvent;
        if (pointerType !== "mouse" && tooSoon(timeStamp)) event.preventDefault();
      },
    },
  };
}
