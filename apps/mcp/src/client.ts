import { reveal, revealed } from "./guest-text.js";

/** A write the API takes no idempotencyKey for. Each says in fail.ts what to read before it is sent again. */
export type Keyless = "venue.setConfig" | "reservation.erasure";

/** What a call was, so that its error can say what may be done with it next. */
export interface Sent {
  write: boolean;
  idempotencyKey?: string;
  keyless?: Keyless;
}

export interface Field {
  path: string;
  problem?: "unknown" | "missing" | "invalid" | "unchangeable";
}

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    public retryable?: boolean,
    public details: { fields?: Field[]; retryAfter?: number; sent?: Sent } = {},
  ) {
    super(code);
  }
}

/** No answer of the API: the request or its answer was lost, or something else answered in its place. */
export class NoAnswer extends Error {
  constructor(
    public sent: Sent,
    public status?: number,
    public retryAfter?: number,
  ) {
    super("no usable answer");
  }
}

// Under the 60 seconds an MCP client commonly waits, so that the tool error, with the key to repeat, gets there first.
const ANSWER_TIMEOUT_MS = 45_000;

const baseUrl = process.env.OPENCOVERS_BASE_URL ?? "http://localhost:3000";
const apiKey = process.env.OPENCOVERS_API_KEY ?? "";

/**
 * Builds an API path from a template, encoding every interpolated value as one path segment,
 * so an argument such as "../keys", "x?y" or "x#y" can never select another route.
 */
export function apiPath(strings: TemplateStringsArray, ...values: string[]): string {
  return strings.reduce((out, part, i) => out + part + (i < values.length ? encodeURIComponent(reveal(values[i])) : ""), "");
}

// A write has a key or says it is keyless, so that a new one cannot be added with no advice for a lost answer.
export type RequestOptions = (
  | { method?: "GET"; idempotencyKey?: never; keyless?: never }
  | { method: "POST" | "PUT" | "DELETE"; idempotencyKey: string; keyless?: never }
  | { method: "POST" | "PUT" | "DELETE"; idempotencyKey?: never; keyless: Keyless }
) & {
  body?: unknown;
  query?: Record<string, string | string[] | number | undefined>;
};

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

const PROBLEMS = ["unknown", "missing", "invalid", "unchangeable"] as const;

// An error carries only what has a known shape, so that no text of the server or of a proxy reaches it.
function fieldsOf(body: unknown): Field[] | undefined {
  const listed = (body as { details?: { fields?: unknown } } | undefined)?.details?.fields;
  if (!Array.isArray(listed)) return undefined;
  const fields = listed.flatMap((item: unknown) => {
    const { path, problem } = (item ?? {}) as { path?: unknown; problem?: unknown };
    if (typeof path !== "string" || !/^[A-Za-z0-9_.?\[\]]{1,80}$/.test(path)) return [];
    return [{ path, problem: PROBLEMS.find((known) => known === problem) }];
  });
  return fields.length > 0 ? fields : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function headersOf({ write, idempotencyKey }: Sent): Headers {
  try {
    const headers = new Headers({ "Content-Type": "application/json", apikey: apiKey, "X-OpenCovers-Channel": "mcp" });
    if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
    return headers;
  } catch {
    // The platform's own message repeats the value it refused.
    const next =
      write && idempotencyKey !== undefined
        ? "send the call again with a plain idempotencyKey or without one. If it fails again, tell the person the API key is wrong."
        : "tell the person the API key is wrong.";
    throw new Error(`idempotencyKey or OPENCOVERS_API_KEY holds a character an HTTP header cannot carry. Nothing was sent.\nNext: ${next}`);
  }
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const sent: Sent = { write: method !== "GET", idempotencyKey: options.idempotencyKey, keyless: options.keyless };
  const headers = headersOf(sent);

  let res: Response;
  let text: string;
  try {
    res = await fetch(`${baseUrl}${path}${buildQuery(revealed(options.query))}`, {
      method,
      headers,
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
      ...(options.body !== undefined ? { body: JSON.stringify(revealed(options.body)) } : {}),
    });
    text = await res.text();
  } catch {
    throw new NoAnswer(sent);
  }

  const data = parseJson(text);
  if (res.ok && data !== undefined) return data as T;
  const wait = res.headers.get("retry-after");
  const retryAfter = wait !== null && /^\d{1,6}$/.test(wait) ? Number(wait) : undefined;
  const { code, retryable } = (data ?? {}) as { code?: unknown; retryable?: unknown };
  if (res.ok || typeof code !== "string" || !/^[a-z0-9_]{1,60}$/.test(code)) {
    throw new NoAnswer(sent, res.status, retryAfter);
  }
  throw new ApiError(code, res.status, typeof retryable === "boolean" ? retryable : undefined, {
    fields: fieldsOf(data),
    retryAfter,
    sent,
  });
}
