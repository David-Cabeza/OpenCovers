// @vitest-environment jsdom
// Chromium refuses the clipboard to a widget framed without `allow="clipboard-write"`, as a pasted iframe is.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Joined } from "../src/api";
import { translator } from "../src/messages";
import { WaitlistJoined } from "../src/WaitlistJoin";

afterEach(cleanup);

const t = translator("en");
const joined: Joined = {
  entry: {
    venue: { name: "Casa Test", locale: "en", phone: null },
    date: "2027-01-08",
    window: null,
    partySize: 2,
    status: "waiting",
    guest: { contact: "a***@example.com" },
    linkExpiresAt: "2027-01-09T05:00:00Z",
  },
  waitlistToken: `0f8fad5b-d9cb-469f-a165-70867728950e.${"A".repeat(43)}`,
};

it("leaves the link selected when the browser refuses the clipboard", async () => {
  const user = userEvent.setup();
  const refused = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
  render(<WaitlistJoined t={t} locale="en" joined={joined} />);
  const link = screen.getByLabelText<HTMLInputElement>(t("waitlist.done.linkTitle"));

  await user.click(screen.getByRole("button", { name: t("action.copy") }));

  expect(refused).toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(link));
  expect([link.selectionStart, link.selectionEnd]).toEqual([0, link.value.length]);
  expect(screen.queryByText(t("action.copied"))).toBeNull();
});
