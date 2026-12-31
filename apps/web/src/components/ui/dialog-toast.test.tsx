import { readFileSync } from "node:fs";
import path from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider } from "@/lib/theme";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";

function renderOpenDialog(children?: ReactNode) {
  const changes: boolean[] = [];
  render(
    <ThemeProvider>
      <Dialog open onOpenChange={(open) => changes.push(open)}>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Body</DialogDescription>
          {children}
        </DialogContent>
      </Dialog>
      <Toaster />
    </ThemeProvider>,
  );
  return changes;
}

describe("a toast while a dialog is open", () => {
  afterEach(() => act(() => void toast.dismiss()));

  it("can be dismissed without closing the dialog", async () => {
    // Radix turns pointer events off on <body>; the stylesheet that turns them back on for toasts is not loaded here.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const changes = renderOpenDialog();
    act(() => void toast.error("Could not save"));
    // Sonner captures the pointer on a toast, which jsdom does not implement.
    Element.prototype.setPointerCapture ??= () => {};
    Element.prototype.releasePointerCapture ??= () => {};
    await user.click(await screen.findByText("Could not save"));
    await user.click(document.querySelector<HTMLElement>("[data-close-button]")!);

    await waitFor(() => expect(screen.queryByText("Could not save")).not.toBeInTheDocument());
    expect(changes).toEqual([]);
  });

  it("marks the page while a toast shows, so the dialog can make room for it", async () => {
    renderOpenDialog();
    const root = document.documentElement;
    expect(root).not.toHaveAttribute("data-toast");
    let id: string | number = "";
    act(() => void (id = toast.success("Saved")));
    await waitFor(() => expect(root).toHaveAttribute("data-toast"));
    act(() => void toast.dismiss(id));
    await waitFor(() => expect(root).not.toHaveAttribute("data-toast"));
  });
});

/**
 * Lays a dialog out as the stylesheet does, which is not loaded here: it ends above the room of the messages, 800 px
 * down when there are none. From its end up: 20 px, Delete with 40, 60 of nothing, Keep with 40 and the note with 40.
 */
function layOut(high: number) {
  const box = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 500, width: 500 }) as DOMRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches("[data-sonner-toast]")) return { height: 60 } as DOMRect;
    const bottom = Math.min(400 + high / 2, 800 - room());
    if (this.matches("input")) return box(bottom - 200, bottom - 160);
    if (this.textContent === "Keep" && this.matches("button")) return box(bottom - 160, bottom - 120);
    if (this.matches("button")) return this.textContent === "Delete" ? box(bottom - 60, bottom - 20) : box(0, 0);
    return box(bottom - high, bottom);
  });
}
const room = () => Number.parseFloat(document.documentElement.style.getPropertyValue("--toast-room")) || 0;
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe("a message that comes or goes under an open dialog", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    act(() => void toast.dismiss());
  });

  beforeEach(async () => {
    Element.prototype.scrollIntoView ??= () => {};
    // The last message of the test before has just gone, and a press is held back for a moment after it.
    await wait(550);
  });

  function setup() {
    const pressed: string[] = [];
    const changes = renderOpenDialog(
      <>
        <input aria-label="Note" />
        <button onClick={() => pressed.push("keep")}>Keep</button>
        <button onClick={() => pressed.push("delete")}>Delete</button>
      </>,
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    /** A tap at that height of the screen, and what is there now. */
    const press = (target: Element, clientY: number) => user.pointer({ keys: "[MouseLeft]", target, coords: { clientX: 100, clientY } });
    return { changes, pressed, user, press };
  }
  const remove = () => screen.getByRole("button", { name: "Delete" });
  const outside = () => document.querySelector("[data-slot=dialog-overlay]")!;

  it("does not take for a press what was aimed at another place, and takes the next one", async () => {
    layOut(790);
    const { changes, pressed, press } = setup();
    act(() => void toast.error("Stays"));
    await waitFor(() => expect(room()).toBe(100));
    // Delete was at 735 to 775 and is at 640 to 680, where Keep was.
    await press(outside(), 755);
    await press(remove(), 660);
    expect({ pressed, changes }).toEqual({ pressed: [], changes: [] });

    await wait(550);
    await press(remove(), 660);
    expect(pressed).toEqual(["delete"]);
    await press(outside(), 755);
    expect(changes).toEqual([false]);
  });

  it("takes at once a press on a button that has come where there was no button", async () => {
    layOut(790);
    const { pressed, press } = setup();
    act(() => void toast.error("Stays"));
    act(() => void toast.error("Another"));
    // Two messages take 114: Delete is at 626 to 666, and the note ended at 635.
    await waitFor(() => expect(room()).toBe(114));
    await press(remove(), 630);
    expect(pressed).toEqual(["delete"]);
  });

  it("takes at once a press on what only the message covered", async () => {
    layOut(790);
    const { pressed, press } = setup();
    let id: string | number = "";
    act(() => void (id = toast.error("Stays")));
    await waitFor(() => expect(room()).toBe(100));
    await wait(550);
    act(() => void toast.dismiss(id));
    await waitFor(() => expect(room()).toBe(0));
    // The dialog ended at 700.
    await press(remove(), 755);
    expect(pressed).toEqual(["delete"]);
  });

  // `duration-200` animates every property that has no `transition-property`, and `makeRoom` measures at once.
  it("moves the dialog at once, so that the move is seen when it is measured", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../../index.css"), "utf8");
    const large = css.split("@media (width > 600px) and (height > 500px) {")[1]?.split("\n}\n")[0];
    expect(large).toMatch(/\[data-slot="dialog-content"\] \{\s*transition-property: none;/);
  });

  it("does not hold back a key", async () => {
    layOut(790);
    const { pressed, user } = setup();
    act(() => void toast.error("Stays"));
    await waitFor(() => expect(room()).toBe(100));
    act(() => screen.getByRole("button", { name: "Delete" }).focus());
    await user.keyboard("{Enter}");
    expect(pressed).toEqual(["delete"]);
  });

  it("holds nothing back in a dialog that does not reach the message", async () => {
    layOut(200);
    const { pressed, user } = setup();
    act(() => void toast.error("Stays"));
    await waitFor(() => expect(room()).toBe(100));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(pressed).toEqual(["delete"]);
  });

  it("keeps what is typed, and the field in sight", async () => {
    layOut(790);
    const { user } = setup();
    const note = screen.getByRole("textbox", { name: "Note" });
    const shown = (note.scrollIntoView = vi.fn());
    await user.type(note, "By the window");
    act(() => void toast.error("Stays"));
    await waitFor(() => expect(room()).toBe(100));
    expect(note).toHaveFocus();
    expect(note).toHaveValue("By the window");
    expect(shown).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("does not go to a field that was out of sight", async () => {
    layOut(790);
    setup();
    const note = screen.getByRole("textbox", { name: "Note" });
    act(() => note.focus());
    note.getBoundingClientRect = () => ({ top: -80, bottom: -40 }) as DOMRect;
    const shown = (note.scrollIntoView = vi.fn());
    act(() => void toast.error("Stays"));
    await waitFor(() => expect(room()).toBe(100));
    expect(shown).not.toHaveBeenCalled();
  });

  it("leaves the field active when a press was aimed at another place", async () => {
    layOut(790);
    const { user, press } = setup();
    const note = screen.getByRole("textbox", { name: "Note" });
    await user.type(note, "By the window");
    act(() => void toast.error("Stays"));
    await waitFor(() => expect(room()).toBe(100));
    await press(outside(), 755);
    expect(note).toHaveFocus();
    await press(remove(), 660);
    expect(note).toHaveFocus();
  });

  it("gives the room back when the last message goes", async () => {
    layOut(790);
    setup();
    let id: string | number = "";
    act(() => void (id = toast.error("Stays")));
    await waitFor(() => expect(room()).toBe(100));
    act(() => void toast.dismiss(id));
    await waitFor(() => expect(room()).toBe(0));
  });

  it("makes room for the corner that takes most", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return { height: this.textContent?.includes("long") ? 180 : 60, bottom: 0 } as DOMRect;
    });
    setup();
    act(() => void toast.error("One"));
    act(() => void toast.error("Two"));
    await waitFor(() => expect(room()).toBe(60 + 14 + 40));
    act(() => void toast.error("A long one", { position: "bottom-left" }));
    await waitFor(() => expect(room()).toBe(180 + 40));
  });
});
