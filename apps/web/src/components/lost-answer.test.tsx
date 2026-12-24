import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { CreateKeyDialog } from "@/components/setup/create-key-dialog";
import { InviteDialog } from "@/components/team/invite-dialog";
import { AddWaitlistDialog } from "@/components/waitlist/add-waitlist-dialog";
import { mockApi, renderWithApp, resetApiMocks, type MockResponse } from "@/test/mock-api";

/** Loses the first answer of a route, then answers. */
function loseFirst(body: unknown) {
  let lost = false;
  return (): MockResponse => {
    if (lost) return { status: 201, body };
    lost = true;
    throw new TypeError("Failed to fetch");
  };
}

describe("writes that would repeat after a lost answer", () => {
  afterEach(resetApiMocks);

  it("adds to the waitlist once, under one key", async () => {
    const path = "/v1/venues/v1/waitlist";
    const api = mockApi({ [`POST ${path}`]: loseFirst({ entries: [] }) });
    const user = userEvent.setup();
    renderWithApp(<AddWaitlistDialog venueId="v1" open onOpenChange={() => {}} />);
    const press = () => user.click(screen.getByRole("button", { name: "Add to waitlist" }));
    await press();
    expect(await screen.findByText(/We do not know if the guest was added.*Look in the waitlist/)).toBeInTheDocument();
    await press();
    expect(await screen.findByText("Added to the waitlist")).toBeInTheDocument();
    const keys = api.calls("POST", path).map((r) => r.headers["Idempotency-Key"]);
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it("registers one API key, and shows the one that was registered", async () => {
    const path = "/v1/venues/v1/keys";
    const api = mockApi({ [`POST ${path}`]: loseFirst({ keys: [] }) });
    const user = userEvent.setup();
    renderWithApp(<CreateKeyDialog venueId="v1" open onOpenChange={() => {}} />);
    await user.type(screen.getByLabelText("Principal"), "claude");
    const press = () => user.click(screen.getByRole("button", { name: "Create key" }));
    await press();
    const warning = await screen.findByText(/We do not know if the key was created/);
    const { key } = api.calls("POST", path)[0].body as { key: string };
    expect(document.body.innerHTML).not.toContain(key);
    expect(warning).toBeInTheDocument();
    await press();
    expect(await screen.findByText(key)).toBeInTheDocument();
    expect(api.calls("POST", path)[1].body).toEqual(api.calls("POST", path)[0].body);
  });

  it("does not say an invitation failed when it may exist, and reads the list again", async () => {
    const path = "/v1/venues/v1/invitations";
    mockApi({ [`POST ${path}`]: loseFirst({}) });
    const { queryClient } = renderWithApp(<InviteDialog venueId="v1" open onOpenChange={() => {}} />);
    queryClient.setQueryData(["invitations", "v1"], { invitations: [] });
    await userEvent.setup().click(screen.getByRole("button", { name: "Create invitation" }));
    expect(await screen.findByText("We could not confirm that this was saved. Check and try again.")).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryState(["invitations", "v1"])?.isInvalidated).toBe(true));
  });
});
