import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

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

  const tooSoon = (at: number) => READ_MS > at - asked.current.at;
  /** For what comes out from under a dialog that closes: the second tap on its button lands there. */
  const again = () => {
    asked.current = { ...asked.current, at: eventNow() };
  };

  return {
    question,
    tooSoon,
    again,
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

/**
 * For a dialog whose controls go off while something is on its way. A press that began while they were `off` does
 * nothing, although it ends once they are on again: it was aimed at what the screen said before. `keys` goes on the
 * dialog, `onPointerDownCapture` on what holds the controls, `onFieldCapture` on the fields and `onSaveCapture` on Save.
 */
export function useWholePresses(off: boolean, onReaderTooSoon: () => void) {
  const early = useRef(false);
  const backAt = useRef(Number.NEGATIVE_INFINITY);
  // The key that is about to press a button, until it does or comes up somewhere else.
  const key = useRef<{ name: string; on: EventTarget; early: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!off) return;
    return () => {
      backAt.current = eventNow();
    };
  }, [off]);

  // A program that reads the screen sends a click alone, which does not say when it began: one that comes at once counts
  // as begun before.
  const tooSoon = (event: MouseEvent) => READ_MS > event.timeStamp - backAt.current;
  const drop = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return {
    keys: {
      onKeyDownCapture: ({ key: name, target, repeat }: KeyboardEvent) => {
        if (name !== "Enter" && !(name === " " && target instanceof HTMLButtonElement)) return;
        // Held down. The space bar presses once, as it comes up, and what counts is where and when it went down.
        if (repeat && name === " " && key.current?.name === name && key.current.on === target) return;
        key.current = { name, on: target, early: off || repeat };
      },
      onKeyUpCapture: ({ key: name, target }: KeyboardEvent) => {
        if (name === "Enter" || key.current?.on !== target) key.current = null;
      },
    },
    onPointerDownCapture: () => {
      early.current = off;
    },
    onFieldCapture: (event: MouseEvent) => {
      key.current = null;
      if (event.detail === 0 ? tooSoon(event) : early.current) drop(event);
    },
    onSaveCapture: (event: MouseEvent) => {
      const pressed = key.current;
      key.current = null;
      if (event.detail !== 0) {
        if (early.current) drop(event);
      } else if (pressed) {
        if (pressed.early) drop(event);
      } else if (tooSoon(event)) {
        drop(event);
        onReaderTooSoon();
      }
    },
  };
}
