import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/stores/ui-store";
import { mockApi, renderWithApp, resetApiMocks } from "@/test/mock-api";
import { CreateKeyDialog } from "./create-key-dialog";

const ROUTES = { "POST /v1/venues/v1/keys": { status: 201, body: { keys: [] } } };

async function createKey(extra: Parameters<typeof mockApi>[0] = {}, labels = ["Principal", "Create key"]) {
  const user = userEvent.setup();
  const api = mockApi({ ...ROUTES, ...extra });
  const view = renderWithApp(<CreateKeyDialog venueId="v1" open onOpenChange={() => {}} />);
  await user.type(screen.getByLabelText(labels[0]), "claude");
  await user.click(screen.getByRole("button", { name: labels[1] }));
  await waitFor(() => expect(api.calls("POST", "/v1/venues/v1/keys")).toHaveLength(1));
  const key = (api.calls("POST", "/v1/venues/v1/keys")[0].body as { key: string }).key;
  await screen.findByText(key);
  return { user, key, view };
}

const clipboard = () => navigator.clipboard.readText();

describe("CreateKeyDialog, after the key is created", () => {
  afterEach(() => {
    resetApiMocks();
    useUiStore.setState({ locale: "en" });
  });

  it("copies a Claude Desktop configuration that carries the new key and this origin", async () => {
    const { user, key } = await createKey();
    await user.click(screen.getByRole("button", { name: "Copy Claude Desktop configuration" }));
    expect(JSON.parse(await clipboard())).toEqual({
      mcpServers: {
        opencovers: {
          command: "npx",
          args: ["-y", "@opencovers/mcp"],
          env: { OPENCOVERS_API_KEY: key, OPENCOVERS_BASE_URL: window.location.origin },
        },
      },
    });
  });

  it("copies a one-line Claude Code command, with the server name before --env", async () => {
    const { user, key } = await createKey();
    await user.click(screen.getByRole("button", { name: "Copy Claude Code command" }));
    expect(await clipboard()).toBe(
      `claude mcp add opencovers --env OPENCOVERS_API_KEY=${key} --env OPENCOVERS_BASE_URL=${window.location.origin} -- npx -y @opencovers/mcp`,
    );
  });

  it("keeps the venue id for an older engine, and says Claude finds the venue itself", async () => {
    const { user } = await createKey();
    expect(screen.getByText(/Claude finds the venue by itself.*older version.*give it this id/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy venue id" }));
    expect(await clipboard()).toBe("v1");
  });

  it("warns about Node, the computer it runs on and the web chat", async () => {
    await createKey();
    expect(screen.getByText(/Node\.js 22\.9 or newer/)).toHaveTextContent(/your own computer.*claude\.ai web chat cannot use it/);
  });

  it("still copies the key itself", async () => {
    const { user, key } = await createKey();
    await user.click(screen.getByRole("button", { name: "Copy key" }));
    expect(await clipboard()).toBe(key);
  });

  it("says so, without the key, when the clipboard refuses", async () => {
    const { user, key } = await createKey();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
    await user.click(screen.getByRole("button", { name: "Copy Claude Code command" }));
    const notice = await screen.findByText("Could not copy. Select the text and copy it by hand.");
    expect(notice).not.toHaveTextContent(key);
  });

  it("keeps the key out of storage, the address and the query cache", async () => {
    const { user, key, view } = await createKey();
    await user.click(screen.getByRole("button", { name: "Copy Claude Desktop configuration" }));
    const cached = view.queryClient.getQueryCache().getAll().map((q) => q.state.data);
    const mutations = view.queryClient.getMutationCache().getAll().map((m) => m.state);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.location.href, cached, mutations])).not.toContain(key);
  });

  it("says when the sandbox, and the key with it, is deleted in the hosted demo", async () => {
    await createKey({
      "GET /api/demo/status": { body: { enabled: true, venueId: "v1", expiresAt: "2026-12-15T12:00:00Z" } },
    });
    expect(await screen.findByText(/deleted with the sandbox on December 15, 2026 unless the sandbox is used again/)).toBeInTheDocument();
  });

  it("says nothing about a sandbox outside the demo", async () => {
    await createKey({ "GET /api/demo/status": { body: { enabled: false } } });
    expect(screen.queryByText(/sandbox/)).not.toBeInTheDocument();
  });

  it("is in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    await createKey({}, ["Principal", "Crear clave"]);
    expect(screen.getByText(/Node\.js 22\.9 o posterior/)).toHaveTextContent(/chat web de claude\.ai no puede usarlo/);
    expect(screen.getByRole("button", { name: "Copiar la configuración de Claude Desktop" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copiar el comando de Claude Code" })).toBeInTheDocument();
  });

  it("stays open on a press outside, which would lose the key for good", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    mockApi(ROUTES);
    renderWithApp(<CreateKeyDialog venueId="v1" open onOpenChange={onOpenChange} />);
    await user.type(screen.getByLabelText("Principal"), "claude");
    await user.click(screen.getByRole("button", { name: "Create key" }));
    await screen.findByRole("button", { name: "Copy key" });

    await user.click(document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement);
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
