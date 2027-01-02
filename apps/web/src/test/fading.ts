import { act } from "@testing-library/react";
import { vi } from "vitest";

/**
 * Dialogs fade as in a browser: one that closes stays on the page, with its buttons, until `faded`. `vi.restoreAllMocks`
 * ends it.
 */
export function fading() {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((node, pseudo) => {
    const styles = real(node, pseudo);
    if (node.matches("[data-slot=dialog-content], [data-slot=dialog-overlay]"))
      Object.defineProperty(styles, "animationName", { get: () => `fade-${node.getAttribute("data-state")}` });
    return styles;
  });
}

export const faded = () =>
  act(async () => {
    for (const node of document.querySelectorAll("[data-state=closed][data-slot^=dialog-]"))
      node.dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName: "fade-closed" }));
  });
