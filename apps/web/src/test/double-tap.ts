import { act, screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect, vi } from "vitest";

const ASKED = Date.parse("2026-11-20T20:30:00");

/** Call before the question opens. The clock then stands still, so no test depends on how fast it runs. */
export const holdTheClock = () => vi.useFakeTimers({ toFake: ["Date"], now: ASKED });

/** Taps every answer of the open question, and the page behind it, when the second tap of a double tap comes. */
export async function doubleTap(user: UserEvent, answers: string[]) {
  for (const ms of [120, 450]) {
    vi.setSystemTime(ASKED + ms);
    for (const name of [...answers, "Close"]) {
      const target = within(screen.getByRole("dialog")).getByRole("button", { name });
      await user.pointer({ keys: "[TouchA]", target });
    }
    await user.pointer({ keys: "[TouchA]", target: document.querySelector("[data-slot=dialog-overlay]")! });
  }
  expect(screen.getByRole("dialog")).toBeInTheDocument();
}

export const AT_ONCE = [
  {
    by: "a keyboard",
    answer: async (user: UserEvent, button: HTMLElement) => {
      act(() => button.focus());
      await user.keyboard("{Enter}");
    },
  },
  { by: "a screen reader", answer: async (_: UserEvent, button: HTMLElement) => act(() => button.click()) },
];
