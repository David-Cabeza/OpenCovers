import { leaveBookingWrites } from "@/hooks/use-booking-write";
import { leaveWrites } from "@/hooks/use-keyed-write";
import { ThemeProvider } from "@/lib/theme";
import { QueryClient, QueryClientProvider, type DefaultOptions } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { Toaster, toast } from "sonner";
import { vi } from "vitest";

const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture = () => false;
proto.setPointerCapture = () => {};
proto.releasePointerCapture = () => {};
proto.scrollIntoView ??= () => {};

export function resetApiMocks() {
  vi.unstubAllGlobals();
  leaveWrites();
  leaveBookingWrites();
  toast.dismiss();
}

export interface MockResponse {
  status?: number;
  body?: unknown;
}

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

type Handler = MockResponse | ((req: RecordedRequest) => MockResponse);

// Every venue has a config, and the screens that show a day wait for it. At `00:00` a night is its calendar date.
// Choosing a table waits for the floor and the agenda, so they are read too: an empty room.
const DEFAULT_ROUTES: Record<string, Handler> = {
  "GET /v1/venues/v1/config": { body: { dayChangeTime: "00:00" } },
  "GET /v1/venues/v1/floor": { body: { tables: [] } },
  "GET /v1/venues/v1/agenda": { body: { reservations: [] } },
};

export function mockApi(given: Record<string, Handler>) {
  const routes = { ...DEFAULT_ROUTES, ...given };
  const requests: RecordedRequest[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const raw = typeof init?.body === "string" ? init.body : undefined;
    const req: RecordedRequest = {
      method,
      path,
      // A JSON body parsed, any other (a logo upload sends the file) as it was sent.
      body: raw ? JSON.parse(raw) : (init?.body ?? undefined),
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    requests.push(req);
    const key = Object.keys(routes).find((k) => {
      const [m, p] = k.split(" ");
      return m === method && path.split("?")[0] === p;
    });
    if (!key) return new Response(JSON.stringify({ code: "not_found" }), { status: 404 });
    const handler = routes[key];
    const res = typeof handler === "function" ? handler(req) : handler;
    return new Response(JSON.stringify(res.body ?? {}), {
      status: res.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    requests,
    writes: () => requests.filter((r) => r.method !== "GET"),
    calls: (method: string, path: string) =>
      requests.filter((r) => r.method === method && r.path.split("?")[0] === path),
  };
}

export function renderWithApp(ui: ReactElement, queries: DefaultOptions["queries"] = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { ...queries, retry: false }, mutations: { retry: false } },
  });
  return Object.assign(
    render(
      <ThemeProvider>
        <QueryClientProvider client={client}>
          {ui}
          <Toaster />
        </QueryClientProvider>
      </ThemeProvider>,
    ),
    { queryClient: client },
  );
}
