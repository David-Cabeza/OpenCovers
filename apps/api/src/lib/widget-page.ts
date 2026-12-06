import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

// The widget page of ADR-0017 section 1: an HTML shell the API serves per venue, because `frame-ancestors`
// differs per venue, and the hashed widget build it loads from `/w/assets/`.

type Env = Record<string, string | undefined>;

/**
 * Where the API serves the widget. `any`: no `WIDGET_ADDRESS` outside production, the local development
 * exception that lets the staff app's dev server proxy `/w/*`. `off`: production without `WIDGET_ADDRESS`.
 * `host`: only requests for that host get the widget.
 */
export type WidgetServing = { kind: "any" } | { kind: "off" } | { kind: "host"; host: string; origin: string };

function hostOf(address: string): URL | null {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`);
  } catch {
    return null;
  }
}

export function widgetServingFromEnv(env: Env = process.env): WidgetServing {
  const address = env.WIDGET_ADDRESS?.trim();
  if (!address) return env.NODE_ENV === "production" ? { kind: "off" } : { kind: "any" };
  const url = hostOf(address);
  if (!url || !url.hostname || url.pathname !== "/" || url.search || url.username) {
    throw new Error(`WIDGET_ADDRESS must be a host such as book.example.com. Got "${address}".`);
  }
  // Cookies ignore the port, so a widget on the staff app's host name would share the staff session cookie.
  const staff = [env.BETTER_AUTH_URL, ...(env.TRUSTED_ORIGINS?.split(",") ?? [])]
    .map((origin) => origin && hostOf(origin.trim())?.hostname)
    .filter(Boolean);
  if (staff.includes(url.hostname)) {
    throw new Error(
      `WIDGET_ADDRESS (${url.hostname}) must be a host name of its own, not the staff app's (ADR-0017, Q1).`,
    );
  }
  return { kind: "host", host: url.host, origin: url.origin };
}

/**
 * The origin of a link the API builds to `/r`: `WIDGET_ADDRESS`, or, outside production without it, the API's own
 * `BETTER_AUTH_URL`, which then serves `/r` on any host. Never the request's `Host`, which the sender chooses.
 * Null when the API serves no widget.
 */
export function widgetOrigin(serving: WidgetServing, env: Env = process.env): string | null {
  if (serving.kind === "host") return serving.origin;
  if (serving.kind === "off") return null;
  return hostOf(env.BETTER_AUTH_URL?.trim() || "http://localhost:3000")?.origin ?? null;
}

export function servesWidgetOn(serving: WidgetServing, requestUrl: string): boolean {
  if (serving.kind === "any") return true;
  if (serving.kind === "off") return false;
  return new URL(requestUrl).host.toLowerCase() === serving.host;
}

export function describeWidgetServing(serving: WidgetServing): string {
  if (serving.kind === "host") return `widget page: served on ${serving.host} only`;
  if (serving.kind === "off") return "widget page: off (set WIDGET_ADDRESS to serve it)";
  return "widget page: served on any host (development; set WIDGET_ADDRESS in production)";
}

const POLICY =
  "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' https: data:; " +
  "style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; object-src 'none'";

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const FRAME_ANCESTOR = new RegExp(`^https://${LABEL}(?:\\.${LABEL})*(?::[0-9]{1,5})?$`);

/** An `https` origin in lower case, with only the characters a CSP host source allows. */
export const isFrameAncestor = (value: string) => FRAME_ANCESTOR.test(value);

/** Entries that are not a plain origin, such as a value stored before the stricter check, are left out. */
export function widgetCsp(allowedOrigins: readonly string[]): string {
  const origins = allowedOrigins.filter(isFrameAncestor);
  const ancestors = origins.length === 0 ? "'none'" : ["'self'", ...origins].join(" ");
  return `${POLICY}; frame-ancestors ${ancestors}`;
}

export function widgetHeaders(allowedOrigins: readonly string[]): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": widgetCsp(allowedOrigins),
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
}

/**
 * The self-service page `/r`. It is never framed, by any venue, because it holds a guest's capability token: no
 * framing at all, and `X-Frame-Options: DENY` for browsers that ignore `frame-ancestors`.
 */
export function selfServiceHeaders(): Record<string, string> {
  return { ...widgetHeaders([]), "X-Frame-Options": "DENY" };
}

export const SELF_SERVICE_TITLES: Record<string, string> = {
  es: "Tu reserva",
  en: "Your booking",
  ca: "La teva reserva",
  fr: "Votre réservation",
  de: "Deine Reservierung",
  it: "La tua prenotazione",
  pt: "A sua reserva",
};

/** The title of `/r/waitlist`, the page of a waitlist leave link (ADR-0021). ca to pt are machine-assisted; a native review improves them. */
export const WAITLIST_TITLES: Record<string, string> = {
  es: "Tu lista de espera",
  en: "Your waitlist entry",
  ca: "La teva llista d'espera",
  fr: "Votre liste d'attente",
  de: "Deine Warteliste",
  it: "La tua lista d'attesa",
  pt: "A sua lista de espera",
};

export interface WidgetAssets {
  scripts: string[];
  styles: string[];
}

export const defaultWidgetDist = () => path.resolve(import.meta.dirname, "../../../widget/dist");

const MANIFEST_ENTRY = "src/main.tsx";
let cached: { file: string; mtimeMs: number; assets: WidgetAssets } | null = null;

/** The entry script and styles from the Vite manifest, or null when the widget is not built. */
export function widgetAssets(dist: string): WidgetAssets | null {
  const file = path.join(dist, ".vite", "manifest.json");
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (cached && cached.file === file && cached.mtimeMs === mtimeMs) return cached.assets;
  const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<string, { file: string; css?: string[] }>;
  const entry = manifest[MANIFEST_ENTRY];
  if (!entry) return null;
  const assets = { scripts: [entry.file], styles: entry.css ?? [] };
  cached = { file, mtimeMs, assets };
  return assets;
}

const ASSET_NAME = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(js|css|woff2|svg|png)$/;
const ASSET_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
  svg: "image/svg+xml",
  png: "image/png",
};

/** One built asset by its file name, never a path, so nothing outside `dist/assets` can be read. */
export function readWidgetAsset(dist: string, name: string): { body: Buffer; type: string } | null {
  const match = ASSET_NAME.exec(name);
  if (!match) return null;
  try {
    return { body: readFileSync(path.join(dist, "assets", name)), type: ASSET_TYPES[match[2]] };
  } catch {
    return null;
  }
}

let embedCached: { file: string; mtimeMs: number; script: EmbedScript } | null = null;

export interface EmbedScript {
  body: Buffer;
  etag: string;
}

/** `embed.js` (stage 10), which Vite copies from the widget's `public` folder to the root of the build. */
export function widgetEmbedScript(dist: string): EmbedScript | null {
  const file = path.join(dist, "embed.js");
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return null;
  }
  if (embedCached && embedCached.file === file && embedCached.mtimeMs === mtimeMs) return embedCached.script;
  const body = readFileSync(file);
  const script = { body, etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"` };
  embedCached = { file, mtimeMs, script };
  return script;
}

/**
 * A venue's page loads `embed.js` with a plain `<script>` from another origin, which needs no CORS. Its URL has no
 * version, so the cache is short and revalidates by content hash. `Cross-Origin-Resource-Policy` lets a host page
 * that requires it (`Cross-Origin-Embedder-Policy: require-corp`) load the script.
 */
export function embedScriptHeaders(etag: string): Record<string, string> {
  return {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "public, max-age=300",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export function widgetHtml(opts: { lang: string; title: string; assets: WidgetAssets }): string {
  const styles = opts.assets.styles.map((f) => `<link rel="stylesheet" href="/w/${escapeHtml(f)}">`).join("");
  const scripts = opts.assets.scripts.map((f) => `<script type="module" src="/w/${escapeHtml(f)}"></script>`).join("");
  return (
    `<!doctype html><html lang="${escapeHtml(opts.lang)}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${escapeHtml(opts.title)}</title>${styles}${scripts}</head>` +
    `<body><div id="root"></div></body></html>`
  );
}

// What the guest reads at an address that holds no booking page, per widget locale. ca, fr, de, it and pt are
// machine-assisted, like the widget catalogs; a native review improves them (ADR-0024).
const NOT_FOUND_TEXT: Record<string, { title: string; body: string }> = {
  es: {
    title: "Esta dirección de reservas no existe",
    body: "No existe o ya no está activa. Reserva desde la web del restaurante o llámalo directamente.",
  },
  en: {
    title: "This booking address does not exist",
    body: "It does not exist or is no longer active. Book from the restaurant's website or call them directly.",
  },
  ca: {
    title: "Aquesta adreça de reserves no existeix",
    body: "No existeix o ja no està activa. Reserva des del web del restaurant o truca-hi directament.",
  },
  fr: {
    title: "Cette adresse de réservation n'existe pas",
    body: "Elle n'existe pas ou n'est plus active. Réservez depuis le site du restaurant ou appelez-le directement.",
  },
  de: {
    title: "Diese Buchungsadresse gibt es nicht",
    body: "Sie existiert nicht oder ist nicht mehr aktiv. Buche über die Website des Restaurants oder ruf direkt dort an.",
  },
  it: {
    title: "Questo indirizzo di prenotazione non esiste",
    body: "Non esiste o non è più attivo. Prenota dal sito del ristorante o chiamalo direttamente.",
  },
  pt: {
    title: "Este endereço de reservas não existe",
    body: "Não existe ou já não está ativo. Reserve no site do restaurante ou ligue diretamente.",
  },
};

const NOT_FOUND_STYLE =
  "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;" +
  "box-sizing:border-box;font:16px/1.5 system-ui,-apple-system,sans-serif;color:#1f2933;background:#fff}" +
  "main{max-width:28rem}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0 0 .5rem}.en{color:#52606d;font-size:.9rem}" +
  "@media(prefers-color-scheme:dark){body{color:#e4e7eb;background:#121417}.en{color:#9aa5b1}}";

/**
 * The page for an unknown, rotated or disabled key and for a host that is not the widget's. The language comes from
 * `?lang=` or `Accept-Language`, never from the key, so the three causes still read the same. Without a supported
 * language it reads Spanish, with an English line below.
 */
export function notFoundHtml(lang?: string | null, acceptLanguage?: string | null): string {
  const wanted = [lang, ...(acceptLanguage?.split(",").map((part) => part.split(";")[0].trim().slice(0, 2)) ?? [])];
  const chosen = wanted.find((code): code is string => !!code && Object.hasOwn(NOT_FOUND_TEXT, code.toLowerCase()));
  const code = chosen?.toLowerCase() ?? "es";
  const text = NOT_FOUND_TEXT[code];
  const english = chosen ? null : NOT_FOUND_TEXT.en;
  return (
    `<!doctype html><html lang="${code}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">` +
    `<title>${escapeHtml(text.title)}</title><style>${NOT_FOUND_STYLE}</style></head><body><main>` +
    `<h1>${escapeHtml(text.title)}</h1><p>${escapeHtml(text.body)}</p>` +
    (english ? `<p class="en" lang="en">${escapeHtml(english.body)}</p>` : "") +
    `</main></body></html>`
  );
}
