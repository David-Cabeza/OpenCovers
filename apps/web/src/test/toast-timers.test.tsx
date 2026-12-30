import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { expect, it } from "vitest";
import { renderWithApp } from "@/test/mock-api";

// The two go together: the first ends with a toast on its way out, as a file can, and the second closes the window as
// Vitest does after the last test. A timer left alive throws there, and Vitest fails the run with "window is not defined".
it("ends while one toast is leaving and another is arriving", async () => {
  renderWithApp(<p>Page</p>);
  toast("Saved", { action: { label: "Undo", onClick: () => {} } });
  await userEvent.setup({ pointerEventsCheck: 0 }).click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(document.querySelector("[data-sonner-toast]")).toHaveAttribute("data-removed", "true"));
  toast("Another");
});

it("leaves no timer to run once the window is closed", async () => {
  const open = Object.getOwnPropertyDescriptor(globalThis, "window")!;
  Reflect.deleteProperty(globalThis, "window");
  try {
    expect(typeof window).toBe("undefined");
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    Object.defineProperty(globalThis, "window", open);
  }
});
