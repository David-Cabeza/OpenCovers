import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import type { Role } from "@/lib/api";
import { ThemeProvider } from "@/lib/theme";
import { useUiStore } from "@/stores/ui-store";
import { VenueSettings } from "./venue-settings";

const CONFIG = {
  enabled: true,
  noticeAddress: "owner@example.com",
  notificationsEnabled: true,
  resendConfigured: true,
  fromEmail: "reservas@example.com",
  slotIntervalMinutes: 30,
  leadTimeMinutes: 60,
  lastSeatingOffsetMinutes: 45,
  overbookingCeiling: 0,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockApi(putResponse: () => Response) {
  const puts: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") {
        puts.push(JSON.parse(String(init.body)));
        return putResponse();
      }
      return json(CONFIG);
    }),
  );
  return puts;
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

async function ceilingInput() {
  const input = await screen.findByLabelText("Overbooking ceiling");
  await waitFor(() => expect(screen.getByLabelText("Slot interval")).toHaveValue(30));
  return input;
}

describe("VenueSettings overbooking ceiling", () => {
  afterEach(() => {
    toast.dismiss();
    vi.unstubAllGlobals();
  });

  it("explains the setting in plain words", async () => {
    mockApi(() => json(CONFIG));
    renderSettings("admin");

    await ceilingInput();
    expect(screen.getByText(/without a table at the same time/)).toBeInTheDocument();
    expect(screen.getByText(/0\s+turns overbooking off/)).toBeInTheDocument();
    expect(screen.getByText(/need a table assigned before they can be seated/)).toBeInTheDocument();
    expect(screen.getByText(/Only an admin can change this/)).toBeInTheDocument();
  });

  it("saves the ceiling together with the current values of the other settings", async () => {
    const user = userEvent.setup();
    const puts = mockApi(() => json({ ...CONFIG, overbookingCeiling: 6 }));
    renderSettings("admin");

    const input = await ceilingInput();
    await user.clear(input);
    await user.type(input, "6");
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({
      enabled: true,
      noticeAddress: "owner@example.com",
      notificationsEnabled: true,
      fromEmail: "reservas@example.com",
      slotIntervalMinutes: 30,
      leadTimeMinutes: 60,
      lastSeatingOffsetMinutes: 45,
      overbookingCeiling: 6,
    });
  });

  it("sends 0 when the ceiling is left at its default", async () => {
    const user = userEvent.setup();
    const puts = mockApi(() => json(CONFIG));
    renderSettings("admin");

    await ceilingInput();
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ overbookingCeiling: 0 });
  });

  it.each(["1001", "-1", "2.5", ""])("does not send an invalid ceiling (%s)", async (value) => {
    const user = userEvent.setup();
    const puts = mockApi(() => json(CONFIG));
    renderSettings("admin");

    const input = await ceilingInput();
    await user.clear(input);
    if (value) await user.type(input, value);
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(
      await screen.findByText("The overbooking ceiling must be a whole number from 0 to 1000."),
    ).toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it.each(["", "0", "4", "241", "7.5"])("does not send an invalid slot interval (%s)", async (value) => {
    const user = userEvent.setup();
    const puts = mockApi(() => json(CONFIG));
    renderSettings("admin");

    await ceilingInput();
    const input = screen.getByLabelText("Slot interval");
    await user.clear(input);
    if (value) await user.type(input, value);
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(
      await screen.findByText("The slot interval must be a whole number of minutes from 5 to 240."),
    ).toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it("leaves out a stored slot interval outside the range when it is not changed", async () => {
    const user = userEvent.setup();
    const puts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PUT") puts.push(JSON.parse(String(init.body)));
        return json({ ...CONFIG, slotIntervalMinutes: 1 });
      }),
    );
    renderSettings("admin");

    await waitFor(() => expect(screen.getByLabelText("Slot interval")).toHaveValue(1));
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).not.toHaveProperty("slotIntervalMinutes");
  });

  it("shows a friendly message when the API answers 403", async () => {
    const user = userEvent.setup();
    mockApi(() => json({ code: "forbidden", message: "forbidden" }, 403));
    renderSettings("admin");

    await ceilingInput();
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await screen.findByText("Only an admin can change venue settings.")).toBeInTheDocument();
  });

  it("asks to retry later when the API answers 429", async () => {
    const user = userEvent.setup();
    mockApi(() => json({ code: "rate_limited", message: "slow down" }, 429));
    renderSettings("admin");

    await ceilingInput();
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();
  });

  it("does not show a raw unknown code", async () => {
    const user = userEvent.setup();
    mockApi(() => json({ code: "db_exploded", message: "x" }, 500));
    renderSettings("admin");

    await ceilingInput();
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await screen.findByText("Could not save the settings.")).toBeInTheDocument();
    expect(screen.queryByText("db_exploded")).not.toBeInTheDocument();
  });

  it("locks the field for a user who is not an admin", async () => {
    mockApi(() => json(CONFIG));
    renderSettings("write");

    expect(await ceilingInput()).toBeDisabled();
  });
});

describe("VenueSettings day change", () => {
  afterEach(() => {
    toast.dismiss();
    vi.unstubAllGlobals();
    useUiStore.setState({ locale: "en" });
  });

  const WITH_DAY = { ...CONFIG, dayChangeTime: "05:00" };

  /** The config as stored, and a save that answers with it and the warnings given. */
  function server(warnings: unknown[] = [], stored: Record<string, unknown> = WITH_DAY) {
    const puts: Record<string, unknown>[] = [];
    let current = stored;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method !== "PUT") return json(current);
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        puts.push(body);
        current = { ...current, ...body };
        return json({ ...current, warnings });
      }),
    );
    return puts;
  }

  const field = () => screen.findByLabelText("The day changes at");
  const loaded = () => waitFor(() => expect(screen.getByLabelText("The day changes at")).toHaveValue("05:00"));
  const change = async (value: string) => fireEvent.change(await field(), { target: { value } });
  const save = (name = "Save settings") => userEvent.setup().click(screen.getByRole("button", { name }));

  it("shows the venue's time and sends it only when it changes", async () => {
    const puts = server();
    renderSettings("admin");
    await loaded();

    await save();
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).not.toHaveProperty("dayChangeTime");

    await change("04:00");
    await save();
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({ dayChangeTime: "04:00" });
  });

  it("says in plain words what the save warns of", async () => {
    server([
      { code: "day_change_inside_service", message: "raw", services: ["dinner", "late"] },
      { code: "nights_moved", message: "raw", count: 3 },
      { code: "something_new", message: "raw" },
    ]);
    renderSettings("admin");
    await loaded();
    await change("01:00");
    await save();

    expect(
      await screen.findByText(
        "dinner and late are open when the day changes at 01:00, so their bookings are split between two days. Pick a time when they are closed.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("3 upcoming reservations now show on another day. Their dates and times have not changed."),
    ).toBeInTheDocument();
    expect(screen.queryByText("raw")).not.toBeInTheDocument();

    // A warning is about the time that was saved.
    await change("02:00");
    expect(screen.queryByText(/split between two days/)).not.toBeInTheDocument();
  });

  // A region that appears together with its text is not read out.
  it("has its live region on the page, and not hidden, before there is anything to say", async () => {
    server([{ code: "nights_moved", message: "raw", count: 1 }]);
    renderSettings("admin");
    await loaded();

    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();
    expect(region.className).not.toMatch(/hidden/);

    await change("04:00");
    await save();
    await waitFor(() => expect(region).toHaveTextContent("1 upcoming reservation now shows on another day."));
  });

  it("says it in Spanish", async () => {
    useUiStore.setState({ locale: "es" });
    server([{ code: "day_change_inside_service", message: "raw", services: ["cena"] }]);
    renderSettings("admin");
    await waitFor(() => expect(screen.getByLabelText("El día cambia a las")).toHaveValue("05:00"));
    await save("Guardar ajustes");

    expect(
      await screen.findByText(
        "cena está abierto a la hora en que cambia el día (05:00), así que sus reservas se reparten en dos días. Elige una hora en la que esté cerrado.",
      ),
    ).toBeInTheDocument();
  });

  it.each(["08:01", "23:00", ""])("does not send a time outside 00:00 to 08:00 (%s)", async (value) => {
    const puts = server();
    renderSettings("admin");
    await loaded();
    await change(value);
    await save();

    expect(await screen.findByText("The day has to change between 00:00 and 08:00.")).toBeInTheDocument();
    expect(puts).toHaveLength(0);
  });

  it("is locked for a user who is not an admin, and never sent", async () => {
    const puts = server();
    renderSettings("write");
    await loaded();
    expect(await field()).toBeDisabled();

    await save();
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).not.toHaveProperty("dayChangeTime");
  });

  it("is not offered by an engine that has no day change", async () => {
    server([], CONFIG);
    renderSettings("admin");
    await ceilingInput();
    expect(screen.queryByLabelText("The day changes at")).not.toBeInTheDocument();
  });
});
