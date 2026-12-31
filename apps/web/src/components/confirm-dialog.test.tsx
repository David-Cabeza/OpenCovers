import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./confirm-dialog";

const START = Date.parse("2026-11-20T20:30:00");
/** The clock stands still between calls, so no test depends on how fast it runs. */
const at = (ms: number) => vi.setSystemTime(START + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(asks: ReactNode = "Nobody is seated.") {
  const said: string[] = [];
  const dialog = (description: ReactNode) => (
    <ConfirmDialog
      open
      title="Cancel it?"
      description={description}
      confirmLabel="Yes"
      keepLabel="No"
      instead={{ label: "Something else", onPick: () => said.push("instead") }}
      onConfirm={() => said.push("confirm")}
      onClose={() => said.push("close")}
    />
  );
  const { rerender } = render(dialog(asks));
  const user = userEvent.setup();
  return {
    said,
    user,
    change: async () => act(async () => rerender(dialog("They are seated."))),
    tap: (target: Element) => user.pointer({ keys: "[TouchA]", target }),
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const overlay = () => document.querySelector("[data-slot=dialog-overlay]")!;

it.each([
  { what: "yes", target: () => button("Yes"), says: "confirm" },
  { what: "the third answer", target: () => button("Something else"), says: "instead" },
  { what: "no", target: () => button("No"), says: "close" },
  { what: "the cross", target: () => button("Close"), says: "close" },
  { what: "the page behind", target: overlay, says: "close" },
])("takes no second tap of a double tap for an answer, on $what, and takes the next one", async ({ target, says }) => {
  const { said, tap } = setup();
  at(300);
  await tap(target());
  expect(said).toEqual([]);
  at(700);
  await tap(target());
  expect(said).toEqual([says]);
});

it("takes no tap for the answer to a question that has just changed", async () => {
  const { said, tap, change } = setup();
  at(5_000);
  await change();
  at(5_200);
  await tap(button("No"));
  await tap(button("Yes"));
  expect(said).toEqual([]);
  at(5_700);
  await tap(button("Yes"));
  expect(said).toEqual(["confirm"]);
});

it("has nothing to confirm once it is over, and takes no tap for a no before that can be read", async () => {
  const said: string[] = [];
  const dialog = (over: boolean) => (
    <ConfirmDialog
      open
      over={over}
      title={over ? "It was undone." : "Cancel it?"}
      description="Nobody is seated."
      confirmLabel="Yes"
      keepLabel="No"
      onConfirm={() => said.push("confirm")}
      onClose={() => said.push("close")}
    />
  );
  const { rerender } = render(dialog(false));
  const user = userEvent.setup();
  const tap = (target: Element) => user.pointer({ keys: "[TouchA]", target });
  at(5_000);
  await act(async () => rerender(dialog(true)));
  expect(screen.getByRole("alert")).toHaveTextContent("It was undone.Nobody is seated.");
  expect(screen.queryByRole("button", { name: "Yes" })).not.toBeInTheDocument();
  // The place of the button that went holds nothing that can be pressed, and is still taken.
  const place = screen.getByText("Yes");
  expect(place).toHaveClass("invisible");
  expect(button("No").nextElementSibling).toBe(place);

  at(5_200);
  await tap(button("No"));
  await tap(overlay());
  expect(said).toEqual([]);
  at(5_700);
  await tap(place);
  expect(said).toEqual([]);
  await tap(button("No"));
  expect(said).toEqual(["close"]);
});

it("lets a button of the question itself be tapped at once", async () => {
  const again = vi.fn();
  const { said, tap } = setup(<button onClick={again}>Count again</button>);
  await tap(button("Count again"));
  expect(again).toHaveBeenCalledOnce();
  expect(said).toEqual([]);
});

it("lets a keyboard, a screen reader and one click of a mouse answer at once", async () => {
  const { said, user } = setup();
  button("Yes").focus();
  await user.keyboard("{Enter}");
  button("Something else").click();
  await user.click(button("Yes"));
  expect(said).toEqual(["confirm", "instead", "confirm"]);
});

it("takes no second click of a double click for an answer", async () => {
  const { said, user } = setup();
  at(200);
  await user.dblClick(button("Yes"));
  // The first of the two is a click of its own here: only the second is the end of a double one.
  expect(said).toEqual(["confirm"]);
});
