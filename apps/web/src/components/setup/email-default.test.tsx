import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import type { Role, VenueConfig } from "@/lib/api";
import { ThemeProvider } from "@/lib/theme";
import { useUiStore } from "@/stores/ui-store";
import { VenueSettings } from "./venue-settings";

const BASE: VenueConfig = {
  enabled: true,
  noticeAddress: "owner@example.com",
  notificationsEnabled: false,
  notificationsChoice: "default",
  resendConfigured: true,
  fromEmail: "reservas@example.com",
  slotIntervalMinutes: 30,
  leadTimeMinutes: 60,
  lastSeatingOffsetMinutes: 45,
  overbookingCeiling: 0,
  maxAdvanceDays: null,
  maxActivePerGuestPerDay: null,
  blockedDates: [],
  capabilities: { defaultsGuestEmail: true },
  emailDefault: { ready: false, missing: ["confirmation"], confirmedAt: null, digest: "d1" },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** `config` is what GET answers now. Calls to the two writes are kept for the checks. */
function mockApi(config: () => VenueConfig, post: () => Response = () => json(config())) {
  const calls = { puts: [] as unknown[], posts: [] as unknown[], gets: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PUT") {
        calls.puts.push(JSON.parse(String(init.body)));
        return json(config());
      }
      if (init?.method === "POST" && url.endsWith("/config/email-identity")) {
        calls.posts.push(JSON.parse(String(init.body)));
        return post();
      }
      if (url.endsWith("/config")) {
        calls.gets += 1;
        return json(config());
      }
      return json({});
    }),
  );
  return calls;
}

function renderSettings(role?: Role) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <VenueSettings venueId="v1" role={role} />
        <Toaster />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

async function ready() {
  await waitFor(() => expect(screen.getByLabelText("Slot interval")).toHaveValue(30));
}

describe("VenueSettings guest email default", () => {
  beforeEach(() => useUiStore.setState({ locale: "en" }));
  afterEach(() => {
    toast.dismiss();
    vi.unstubAllGlobals();
  });

  it("keeps the switch when the instance lacks the capability", async () => {
    const calls = mockApi(() => ({ ...BASE, capabilities: {}, notificationsChoice: undefined, emailDefault: undefined }));
    renderSettings("admin");
    await ready();

    expect(screen.getByRole("switch", { name: "Email confirmations" })).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(calls.puts).toHaveLength(1));
    expect(calls.puts[0]).toHaveProperty("notificationsEnabled", false);
    expect(calls.puts[0]).not.toHaveProperty("notificationsChoice");
  });

  it("sends the choice and not the switch when the instance has it", async () => {
    const calls = mockApi(() => BASE);
    renderSettings("admin");
    await ready();

    expect(screen.queryByRole("switch", { name: "Email confirmations" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Default: on once the restaurant confirms/ })).toBeChecked();
    await userEvent.click(screen.getByRole("radio", { name: "Off" }));
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(calls.puts).toHaveLength(1));
    expect(calls.puts[0]).toHaveProperty("notificationsChoice", "off");
    expect(calls.puts[0]).not.toHaveProperty("notificationsEnabled");
  });

  it("moves the choice with the arrow keys", async () => {
    mockApi(() => BASE);
    renderSettings("admin");
    await ready();

    screen.getByRole("radio", { name: "On" }).focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "Off" })).toBeChecked();
    expect(screen.getByRole("group", { name: "Guest email" })).toBeInTheDocument();
  });

  it("says where to fix each missing item", async () => {
    mockApi(() => ({
      ...BASE,
      emailDefault: {
        ready: false,
        missing: ["sender", "controllerName", "controllerContact", "privacyNoticeUrl", "confirmation"],
        confirmedAt: null,
        digest: "d1",
      },
    }));
    renderSettings("admin");
    await ready();

    expect(screen.getByText("Guest email is not being sent.")).toBeInTheDocument();
    expect(screen.getByText(/Sender: add a Resend API key and a sender address in the fields below/)).toBeInTheDocument();
    expect(screen.getByText(/Name of the data controller: set it in the Online section/)).toBeInTheDocument();
    expect(screen.getByText(/Contact for guests: set it in the Online section/)).toBeInTheDocument();
    expect(screen.getByText(/Privacy notice address: set it in the Online section/)).toBeInTheDocument();
    expect(screen.getByText(/Confirmation: an administrator confirms/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm sender and identity" })).not.toBeInTheDocument();
  });

  it("confirms with the digest, shows what it covers and stays disabled while pending", async () => {
    let release: (response: Response) => void = () => {};
    let current = BASE;
    const calls = mockApi(
      () => current,
      () => new Promise<Response>((resolve) => (release = resolve)) as unknown as Response,
    );
    renderSettings("admin");
    await ready();

    expect(screen.getByText("Sender address: reservas@example.com.")).toBeInTheDocument();
    expect(screen.getByText(/this sender and this restaurant identity/)).toBeInTheDocument();
    expect(screen.getByText(/confirming turns guest email on, even if it was off before/)).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Confirm sender and identity" });
    await userEvent.click(button);
    await waitFor(() => expect(calls.posts).toEqual([{ digest: "d1" }]));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    current = {
      ...BASE,
      notificationsEnabled: true,
      emailDefault: { ready: true, missing: [], confirmedAt: "2026-12-05T10:00:00Z", digest: "d1" },
    };
    release(json(current));
    expect(await screen.findByText("Guest email is being sent.")).toBeInTheDocument();
    expect(screen.getByText(/Details confirmed on/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm sender and identity" })).not.toBeInTheDocument();
  });

  it("asks to save first while the choice or the sender has an unsaved change", async () => {
    const calls = mockApi(() => BASE);
    renderSettings("admin");
    await ready();

    await userEvent.click(screen.getByRole("radio", { name: "On" }));
    expect(screen.getByRole("button", { name: "Confirm sender and identity" })).toBeDisabled();
    expect(screen.getByText(/Save your changes first/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: /Default:/ }));
    expect(screen.getByRole("button", { name: "Confirm sender and identity" })).toBeEnabled();

    await userEvent.type(screen.getByLabelText("From address"), "x");
    expect(screen.getByRole("button", { name: "Confirm sender and identity" })).toBeDisabled();
    expect(calls.posts).toHaveLength(0);
  });

  it("reloads the config on email_identity_changed and does not retry", async () => {
    const calls = mockApi(
      () => BASE,
      () => json({ code: "email_identity_changed", retryable: false }, 409),
    );
    renderSettings("admin");
    await ready();

    const before = calls.gets;
    await userEvent.click(screen.getByRole("button", { name: "Confirm sender and identity" }));
    expect(await screen.findByText(/changed after you read them/)).toBeInTheDocument();
    await waitFor(() => expect(calls.gets).toBeGreaterThan(before));
    expect(calls.posts).toHaveLength(1);
  });

  it("gives a member no button and says an administrator confirms", async () => {
    mockApi(() => BASE);
    renderSettings("write");
    await ready();

    expect(screen.queryByRole("button", { name: "Confirm sender and identity" })).not.toBeInTheDocument();
    expect(screen.getByText("An administrator confirms the sender and identity.")).toBeInTheDocument();
  });

  it("speaks Spanish with email and not correo", async () => {
    useUiStore.setState({ locale: "es" });
    mockApi(() => BASE);
    renderSettings("admin");
    await waitFor(() => expect(screen.getByRole("button", { name: "Confirmar remitente e identidad" })).toBeInTheDocument());

    expect(screen.getByText(/Por defecto: activado cuando el restaurante confirma/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/correo/i);
  });
});
