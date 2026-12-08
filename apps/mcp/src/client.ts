export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    public retryable?: boolean,
    public fields?: string[],
  ) {
    super(code);
  }
}

const baseUrl = process.env.OPENCOVERS_BASE_URL ?? "http://localhost:3000";
const apiKey = process.env.OPENCOVERS_API_KEY ?? "";

/**
 * Builds an API path from a template, encoding every interpolated value as one path segment,
 * so an argument such as "../keys", "x?y" or "x#y" can never select another route.
 */
export function apiPath(strings: TemplateStringsArray, ...values: string[]): string {
  return strings.reduce((out, part, i) => out + part + (i < values.length ? encodeURIComponent(values[i]) : ""), "");
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  query?: Record<string, string | string[] | number | undefined>;
}

function buildQuery(query?: RequestOptions["query"]): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) params.append(key, v);
    } else {
      params.append(key, String(value));
    }
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    apikey: apiKey,
    "X-OpenCovers-Channel": "mcp",
  };
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;

  const res = await fetch(`${baseUrl}${path}${buildQuery(options.query)}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const body = data as { code?: string; retryable?: unknown; details?: { fields?: unknown } } | undefined;
    const fields = Array.isArray(body?.details?.fields)
      ? body.details.fields
          .map((f: unknown) => (f as { path?: unknown } | null)?.path)
          .filter((p: unknown): p is string => typeof p === "string" && /^[A-Za-z0-9_.?\[\]]{1,80}$/.test(p))
      : undefined;
    throw new ApiError(
      body?.code ?? "error",
      res.status,
      typeof body?.retryable === "boolean" ? body.retryable : undefined,
      fields && fields.length > 0 ? fields : undefined,
    );
  }
  return data as T;
}
