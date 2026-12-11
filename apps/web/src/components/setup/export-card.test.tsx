import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";
import { ExportCard } from "./export-card";

const EXPORT = "POST /v1/venues/v1/export";

function setup(response: MockResponse) {
  const calls = mockApi({ [EXPORT]: response });
  const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  URL.createObjectURL = () => "blob:export";
  URL.revokeObjectURL = () => {};
  renderWithApp(<ExportCard venueId="v1" />);
  return { calls, saved, user: userEvent.setup() };
}

async function ask(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Export data" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(/allergies/);
  await user.click(within(dialog).getByRole("button", { name: "Download" }));
}

describe("ExportCard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetApiMocks();
  });

  it("warns about health data before it asks for the file, and saves a whole one", async () => {
    const { saved, user } = setup({ body: { venueId: "v1", complete: true } });
    await ask(user);
    expect(await screen.findByText("Export downloaded")).toBeInTheDocument();
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("does not save a file that was cut short", async () => {
    const { saved, user } = setup({ body: { venueId: "v1" } });
    await ask(user);
    expect(await screen.findByText(/cut short/)).toBeInTheDocument();
    expect(saved).not.toHaveBeenCalled();
  });

  it("says when the venue has used its exports for the day", async () => {
    const { user } = setup({ status: 429, body: { code: "rate_limited" } });
    await ask(user);
    expect(await screen.findByText(/10 exports in 24 hours/)).toBeInTheDocument();
  });
});
