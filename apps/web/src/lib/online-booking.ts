import { t } from "@/i18n";
import type { PublicProfile } from "@/lib/public-profile";

export interface OnlineBooking {
  enabled: boolean;
  bookingKey: string | null;
  allowedOrigins: string[];
  services: string[] | null;
  weekdays: number[] | null;
  minPartySize: number;
  maxPartySize: number;
  leadTimeMinutes: number;
  maxAdvanceDays: number | null;
  selfServiceCutoffMinutes: number;
  maxOpenBookingsPerContact: number | null;
  confirmationMode: string;
  askConsent: boolean;
  locale: string;
  theme: Theme;
  privacyNoticeUrl: string | null;
  /** Who the booking page names as responsible for the guest's data, and how to reach them (C110). Absent on an older instance. */
  controllerName?: string | null;
  controllerContact?: string | null;
  /** Zone names guests may pick online: empty, or 2 to 10 names (ADR-0021). */
  publicZones: string[];
  /** Whether the widget groups available times by service. */
  showServiceNames: boolean;
  /** Whether guests may join the waitlist for a date (ADR-0021). The API refuses true while email is off. */
  waitlistEnabled: boolean;
  /** The booking host of this instance, or null when it has none of its own (C41). Read only. Absent on an older instance. */
  widgetOrigin?: string | null;
  /** The uploaded logo, or null when there is none (C117). Read only. Absent on an older instance. */
  logo?: VenueLogo | null;
  /** Whether this instance takes an upload, and its limits (C119). Read only. Absent on an older instance. */
  logoUpload?: LogoUpload;
}

export type LogoType = "image/png" | "image/jpeg";

/** A logo the venue uploaded, as the engine stored it after removing its metadata (ADR-0042). */
export interface VenueLogo {
  /** Its address on the widget origin. Null on an instance without one. */
  url: string | null;
  version: number;
  contentType: LogoType;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
  source: "upload";
}

export interface LogoUpload {
  uploadAvailable: boolean;
  /** Null while `uploadAvailable` is true. Otherwise the first reason that holds. */
  unavailableReason: "demo" | "no_widget_host" | "no_report_contact" | null;
  maxBytes: number;
  minPixels: number;
  maxPixels: number;
  types: LogoType[];
  /** Where anyone reports an uploaded logo (`LOGO_TAKEDOWN_CONTACT`), or null. */
  reportContact: string | null;
}

/**
 * Why the engine would refuse this file, as the message it would answer with, or null when it passes. The server
 * checks again. The pixels are read with `createImageBitmap`, which the staff app's CSP allows (an `<img>` of a
 * `blob:` address it blocks), and not checked where a browser lacks it.
 */
export async function logoFileProblem(file: File, limits: LogoUpload): Promise<string | null> {
  if (!(limits.types as string[]).includes(file.type)) return t("errors.api.logo_unsupported_type");
  if (file.size > limits.maxBytes) return t("errors.api.logo_too_large");
  if (typeof createImageBitmap !== "function") return null;
  let width: number;
  let height: number;
  try {
    const bitmap = await createImageBitmap(file);
    ({ width, height } = bitmap);
    bitmap.close();
  } catch {
    return t("errors.api.logo_unsupported_type");
  }
  const fits = (n: number) => n >= limits.minPixels && n <= limits.maxPixels;
  return fits(width) && fits(height) ? null : t("errors.api.logo_bad_dimensions");
}

export interface OnlineBookingSaved extends OnlineBooking {
  warnings: { code: string; message: string; ratio?: number; palette?: "light" | "dark" }[];
}

export type OnlineBookingUpdate = Partial<
  Omit<OnlineBooking, "bookingKey" | "confirmationMode" | "askConsent" | "theme" | "widgetOrigin" | "logo" | "logoUpload">
> & { theme?: Theme | null };

export const LOCALES = ["es", "en", "ca", "fr", "de", "it", "pt"] as const;
// Each language is named in itself, so these stay as they are in every language of the app.
export const LOCALE_NAMES: Record<(typeof LOCALES)[number], string> = {
  es: "Español", // i18n-ok
  en: "English", // i18n-ok
  ca: "Català", // i18n-ok
  fr: "Français", // i18n-ok
  de: "Deutsch", // i18n-ok
  it: "Italiano", // i18n-ok
  pt: "Português", // i18n-ok
};

export const COLOR_KEYS = ["primary", "onPrimary", "background", "surface", "text", "muted", "border"] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
export const FONTS = ["system", "serif", "rounded"] as const;
export type Font = (typeof FONTS)[number];

/** The theme tokens of ADR-0017 section 5. An absent key uses the widget's built-in value. */
export interface Theme {
  colors?: Partial<Record<ColorKey, string>>;
  /** The palette for a visitor in dark mode. Present, even empty, means the widget offers its dark look. */
  darkColors?: Partial<Record<ColorKey, string>>;
  radius?: number;
  font?: Font;
  /** The corner radius and font for a visitor in dark mode. Each falls back to `radius` or `font`. */
  darkRadius?: number;
  darkFont?: Font;
  logoUrl?: string | null;
}

/** The widget's built-in theme, as `apps/widget/src/styles.css` and `apps/widget/src/theme.ts` set it. */
export const DEFAULT_THEME = {
  colors: {
    primary: "#1f4d3a",
    onPrimary: "#ffffff",
    background: "#ffffff",
    surface: "#f5f3ef",
    text: "#1c1b19",
    muted: "#5c5852",
    border: "#cfcac1",
  },
  radius: 8,
  font: "system",
} as const satisfies Theme;

/** The widget's dark built-in colors, as the dark block of `apps/widget/src/styles.css` sets them. */
export const DEFAULT_DARK_COLORS: Record<ColorKey, string> = {
  primary: "#6fcf9f",
  onPrimary: "#0d2018",
  background: "#181715",
  surface: "#262420",
  text: "#f1eee8",
  muted: "#a8a39b",
  border: "#4a4640",
};

export const FONT_STACKS: Record<Font, string> = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif',
  rounded:
    'ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", "Arial Rounded MT", "Arial Rounded MT Bold", Calibri, sans-serif',
};

export interface ThemeForm {
  colors: Record<ColorKey, string>;
  /** The dark palette as the form holds it, or null while the venue has none. */
  darkColors: Record<ColorKey, string> | null;
  /** Corner radius in dark mode as text. Empty means the same as in light mode. */
  darkRadius: string;
  radius: string;
  font: Font;
  /** Font in dark mode. Empty means the same as in light mode. */
  darkFont: Font | "";
  logoUrl: string;
}

export function themeToForm(theme: Theme): ThemeForm {
  return {
    colors: { ...DEFAULT_THEME.colors, ...theme.colors },
    // The switch is on for any part of a dark look, so a dark radius or font saved without colors is not lost.
    darkColors:
      theme.darkColors || theme.darkRadius !== undefined || theme.darkFont
        ? { ...DEFAULT_DARK_COLORS, ...theme.darkColors }
        : null,
    radius: String(theme.radius ?? DEFAULT_THEME.radius),
    darkRadius: theme.darkRadius === undefined ? "" : String(theme.darkRadius),
    font: theme.font ?? DEFAULT_THEME.font,
    darkFont: theme.darkFont ?? "",
    logoUrl: theme.logoUrl ?? "",
  };
}

export const defaultThemeForm = (): ThemeForm => themeToForm({});

const HEX = /^#[0-9a-f]{6}$/;

/** A logo address the API accepts: `https`, a host, no credentials, no spaces, up to 2048 characters. */
export function isLogoUrl(text: string): boolean {
  if (text.length > 2048 || /[\s\x00-\x1f\x7f]/.test(text)) return false;
  try {
    const u = new URL(text);
    return u.protocol === "https:" && u.hostname !== "" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}

/**
 * A privacy notice address the API accepts (C64): `https` in any case of the scheme, a host, no credentials, no
 * whitespace or control characters, up to 2048 characters.
 */
export function isPrivacyNoticeUrl(text: string): boolean {
  if (!/^https:\/\//i.test(text) || text.length > 2048 || /[\s\x00-\x1f\x7f]/.test(text)) return false;
  const authority = text.slice(8).split(/[/?#]/, 1)[0] ?? "";
  if (authority === "" || authority.includes("@")) return false;
  try {
    const u = new URL(text);
    return u.protocol === "https:" && u.hostname !== "" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}

/** The theme with every key that equals the built-in value left out, in a fixed key order. */
function compact(theme: Theme): Theme {
  const out: Theme = {};
  const colors: Partial<Record<ColorKey, string>> = {};
  for (const k of COLOR_KEYS) {
    const c = theme.colors?.[k]?.toLowerCase();
    if (c && c !== DEFAULT_THEME.colors[k]) colors[k] = c;
  }
  if (Object.keys(colors).length > 0) out.colors = colors;
  // Any part of a dark look (colors, radius or font) means the widget offers dark mode, and that is kept even when
  // everything equals the built-in value, so it is written as a possibly empty `darkColors`.
  if (theme.darkColors !== undefined || theme.darkRadius !== undefined || theme.darkFont !== undefined) {
    const dark: Partial<Record<ColorKey, string>> = {};
    for (const k of COLOR_KEYS) {
      const c = theme.darkColors?.[k]?.toLowerCase();
      if (c && c !== DEFAULT_DARK_COLORS[k]) dark[k] = c;
    }
    out.darkColors = dark;
  }
  if (theme.radius !== undefined && theme.radius !== DEFAULT_THEME.radius) out.radius = theme.radius;
  if (theme.font !== undefined && theme.font !== DEFAULT_THEME.font) out.font = theme.font;
  // A dark radius or font equal to the light one says nothing, so it is left out.
  if (theme.darkRadius !== undefined && theme.darkRadius !== (theme.radius ?? DEFAULT_THEME.radius)) out.darkRadius = theme.darkRadius;
  if (theme.darkFont !== undefined && theme.darkFont !== (theme.font ?? DEFAULT_THEME.font)) out.darkFont = theme.darkFont;
  if (theme.logoUrl) out.logoUrl = theme.logoUrl;
  return out;
}

/** The theme the form describes, or null after writing its errors into `errors`. */
function parseTheme(form: ThemeForm, errors: FormErrors): Theme | null {
  const radius = int(form.radius, 0, 24, false);
  const darkRadiusText = form.darkRadius.trim();
  const darkRadius = darkRadiusText === "" ? undefined : (int(darkRadiusText, 0, 24, false) ?? undefined);
  const logo = form.logoUrl.trim();
  let ok = true;
  if (radius == null) {
    errors.themeRadius = t("onlinebooking.error.radius");
    ok = false;
  }
  if (form.darkColors && darkRadiusText !== "" && darkRadius === undefined) {
    errors.themeDarkRadius = t("onlinebooking.error.darkRadius");
    ok = false;
  }
  if (logo !== "" && !isLogoUrl(logo)) {
    errors.themeLogoUrl = t("onlinebooking.error.logoUrl");
    ok = false;
  }
  if (COLOR_KEYS.some((k) => !HEX.test(form.colors[k].toLowerCase()))) {
    errors.themeColors = t("onlinebooking.error.colors");
    ok = false;
  }
  const dark = form.darkColors;
  if (dark && COLOR_KEYS.some((k) => !HEX.test(dark[k].toLowerCase()))) {
    errors.themeDarkColors = t("onlinebooking.error.colors");
    ok = false;
  }
  return ok
    ? compact({
        colors: form.colors,
        darkColors: dark ?? undefined,
        radius: radius ?? undefined,
        font: form.font,
        darkRadius: dark ? (darkRadius ?? undefined) : undefined,
        darkFont: dark && form.darkFont !== "" ? form.darkFont : undefined,
        logoUrl: logo || undefined,
      })
    : null;
}

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

const CONTROLLER_FIELDS = [
  ["controllerName", 200],
  ["controllerContact", 300],
] as const;

/** Editable state as the form holds it: numbers as text, origins one per line. */
export interface OnlineBookingForm {
  enabled: boolean;
  /** Service names ticked. Null means every service, also those added later. */
  services: string[] | null;
  weekdays: number[];
  minPartySize: string;
  maxPartySize: string;
  leadTimeMinutes: string;
  maxAdvanceDays: string;
  selfServiceCutoffMinutes: string;
  maxOpenBookingsPerContact: string;
  allowedOrigins: string;
  locale: string;
  privacyNoticeUrl: string;
  controllerName: string;
  controllerContact: string;
  /** Zone names ticked, in the order ticked. */
  publicZones: string[];
  showServiceNames: boolean;
  waitlistEnabled: boolean;
  theme: ThemeForm;
}

export type FormErrors = Partial<
  Record<Exclude<keyof OnlineBookingForm, "theme"> | "themeRadius" | "themeLogoUrl" | "themeColors" | "themeDarkColors" | "themeDarkRadius", string>
>;

export function toForm(s: OnlineBooking): OnlineBookingForm {
  return {
    enabled: s.enabled,
    services: s.services,
    weekdays: s.weekdays ?? ALL_DAYS,
    minPartySize: String(s.minPartySize),
    maxPartySize: String(s.maxPartySize),
    leadTimeMinutes: String(s.leadTimeMinutes),
    maxAdvanceDays: s.maxAdvanceDays === null ? "" : String(s.maxAdvanceDays),
    selfServiceCutoffMinutes: String(s.selfServiceCutoffMinutes),
    maxOpenBookingsPerContact:
      s.maxOpenBookingsPerContact === null ? "" : String(s.maxOpenBookingsPerContact),
    allowedOrigins: s.allowedOrigins.join("\n"),
    locale: s.locale,
    privacyNoticeUrl: s.privacyNoticeUrl ?? "",
    controllerName: s.controllerName ?? "",
    controllerContact: s.controllerContact ?? "",
    publicZones: s.publicZones ?? [],
    showServiceNames: s.showServiceNames ?? false,
    waitlistEnabled: s.waitlistEnabled ?? false,
    theme: themeToForm(s.theme),
  };
}

// The API check (`normalizeOrigin`), apart from the URL parse that also refuses `:443` and ports over 65535.
const ORIGIN = /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::[0-9]{1,5})?$/;

function int(text: string, min: number, max: number, nullable: boolean): number | null | undefined {
  const t = text.trim();
  if (t === "") return nullable ? null : undefined;
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n >= min && n <= max ? n : undefined;
}

function sameSet<T>(a: readonly T[] | null, b: readonly T[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** What a person ticked (true) or unticked (false) in a list. The rest of the list is not theirs to change. */
export type Ticks<T> = ReadonlyMap<T, boolean>;

type ThemeEdits = Partial<Omit<ThemeForm, "colors" | "darkColors">> & {
  colors?: Partial<ThemeForm["colors"]>;
  darkColors?: Partial<ThemeForm["colors"]> | null;
};

/**
 * What a person changed and has not saved. It is kept apart from what is stored, so a new read of the settings neither
 * loses it nor passes off as theirs what somebody else saved.
 */
export type OnlineBookingEdits = Partial<Omit<OnlineBookingForm, "services" | "weekdays" | "publicZones" | "theme">> & {
  services?: Ticks<string>;
  weekdays?: Ticks<number>;
  publicZones?: Ticks<string>;
  theme?: ThemeEdits;
};

/** `stored` null means every value. One put back as it is stored is no longer a change. */
export function tick<T>(
  ticks: Ticks<T> | undefined,
  stored: readonly T[] | null,
  value: T,
  on: boolean,
): Ticks<T> {
  const next = new Map(ticks);
  if ((stored?.includes(value) ?? true) === on) next.delete(value);
  else next.set(value, on);
  return next;
}

function ticked<T>(
  list: readonly T[],
  ticks: Ticks<T> = new Map(),
): T[] {
  const added = [...ticks].filter(([value, on]) => on && !list.includes(value)).map(([value]) => value);
  return [...list.filter((value) => ticks.get(value) !== false), ...added];
}

function tickedServices(stored: string[] | null, ticks: Ticks<string> = new Map(), names: readonly string[]) {
  const before = stored ?? names;
  const changed = new Map([...ticks].filter(([name, on]) => names.includes(name) && before.includes(name) !== on));
  if (changed.size === 0) return stored;
  // The stored list can name a deleted service. The API refuses that name in a list that is sent.
  return ticked(before, changed).filter((name) => names.includes(name));
}

/** The edits without the ones whose value is the same in `than`: what is stored, or the edits that were just saved. */
export function editsOtherThan(than: object, edits: OnlineBookingEdits): OnlineBookingEdits {
  const same = than as Record<string, unknown>;
  return Object.fromEntries(Object.entries(edits).filter(([key, value]) => value !== same[key]));
}

/** The form as the person sees it: what is stored with their changes over it. */
export function withEdits(stored: OnlineBooking, edits: OnlineBookingEdits, serviceNames: readonly string[]): OnlineBookingForm {
  const base = toForm(stored);
  const { theme } = edits;
  const darkColors =
    theme?.darkColors === undefined
      ? base.theme.darkColors
      : theme.darkColors && { ...DEFAULT_DARK_COLORS, ...base.theme.darkColors, ...theme.darkColors };
  return {
    ...base,
    ...edits,
    services: tickedServices(base.services, edits.services, serviceNames),
    weekdays: ticked(base.weekdays, edits.weekdays),
    publicZones: ticked(base.publicZones, edits.publicZones),
    theme: { ...base.theme, ...theme, colors: { ...base.theme.colors, ...theme?.colors }, darkColors },
  };
}

/** One read of the settings and of the venue's services. */
export interface OnlineBookingRead {
  stored: OnlineBooking;
  serviceNames: readonly string[];
}

const everyTicked = (services: readonly string[] | null, names: readonly string[]) =>
  names.every((name) => services?.includes(name) ?? true);

/** The body that saves `edits` over what is stored `now`. `seen` is the read that was on the screen. */
export function parseEdits(edits: OnlineBookingEdits, seen: OnlineBookingRead, now: OnlineBookingRead) {
  const form = withEdits(now.stored, edits, now.serviceNames);
  // Null also opens the services added later, so it takes a person who had every service there is in front of them, all
  // ticked. A list that they did not change stays as it is stored.
  if (
    form.services !== now.stored.services &&
    everyTicked(form.services, now.serviceNames) &&
    now.serviceNames.every((name) => seen.serviceNames.includes(name)) &&
    everyTicked(withEdits(seen.stored, edits, seen.serviceNames).services, seen.serviceNames)
  )
    form.services = null;
  return parseForm(form, now.stored);
}

/** The fields that differ from the stored settings, as a partial PUT body. */
export function parseForm(
  form: OnlineBookingForm,
  stored: OnlineBooking,
): { ok: true; update: OnlineBookingUpdate } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {};
  const update: OnlineBookingUpdate = {};

  if (form.enabled !== stored.enabled) update.enabled = form.enabled;

  const min = int(form.minPartySize, 1, 100, false);
  const max = int(form.maxPartySize, 1, 100, false);
  if (min == null) errors.minPartySize = t("onlinebooking.error.partySize");
  if (max == null) errors.maxPartySize = t("onlinebooking.error.partySize");
  if (min != null && max != null && min > max) errors.maxPartySize = t("onlinebooking.error.partyOrder");
  if (min != null && min !== stored.minPartySize) update.minPartySize = min;
  if (max != null && max !== stored.maxPartySize) update.maxPartySize = max;

  const lead = int(form.leadTimeMinutes, 0, 10080, false);
  if (lead == null) errors.leadTimeMinutes = t("onlinebooking.error.minutes");
  else if (lead !== stored.leadTimeMinutes) update.leadTimeMinutes = lead;

  const advance = int(form.maxAdvanceDays, 0, 1000, true);
  if (advance === undefined) errors.maxAdvanceDays = t("onlinebooking.error.horizon");
  else if (advance !== stored.maxAdvanceDays) update.maxAdvanceDays = advance;

  const cutoff = int(form.selfServiceCutoffMinutes, 0, 10080, false);
  if (cutoff == null) errors.selfServiceCutoffMinutes = t("onlinebooking.error.minutes");
  else if (cutoff !== stored.selfServiceCutoffMinutes) update.selfServiceCutoffMinutes = cutoff;

  const open = int(form.maxOpenBookingsPerContact, 1, 20, true);
  if (open === undefined) errors.maxOpenBookingsPerContact = t("onlinebooking.error.openPerContact");
  else if (open !== stored.maxOpenBookingsPerContact) update.maxOpenBookingsPerContact = open;

  const origins = form.allowedOrigins
    .split(/[\n,]/)
    .map((o) => o.trim().toLowerCase())
    .filter((o) => o !== "");
  if (origins.length > 10) errors.allowedOrigins = t("onlinebooking.error.originsMax");
  else if (origins.some((o) => !ORIGIN.test(o)))
    errors.allowedOrigins =
      t("onlinebooking.error.originsFormat");
  else if (!sameSet(origins, stored.allowedOrigins)) update.allowedOrigins = origins;

  if (form.weekdays.length === 0) errors.weekdays = t("onlinebooking.error.weekdays");
  else {
    const days = form.weekdays.length === 7 ? null : [...form.weekdays].sort((a, b) => a - b);
    if (!sameSet(days, stored.weekdays)) update.weekdays = days;
  }

  if (form.services?.length === 0) errors.services = t("onlinebooking.error.services");
  else if (!sameSet(form.services, stored.services)) update.services = form.services;

  if (form.locale !== stored.locale) update.locale = form.locale;

  const notice = form.privacyNoticeUrl.trim();
  if (notice !== "" && !isPrivacyNoticeUrl(notice))
    errors.privacyNoticeUrl = t("onlinebooking.error.privacyUrl");
  else if (notice !== (stored.privacyNoticeUrl ?? "")) update.privacyNoticeUrl = notice === "" ? null : notice;

  for (const [key, max] of CONTROLLER_FIELDS) {
    const line = form[key].trim();
    // One line of plain text, counted as the API counts it (C110).
    if (line.length > max || /[\p{Cc}\u2028\u2029]/u.test(line))
      errors[key] = t("onlinebooking.error.controllerLine", { max });
    else if (line !== (stored[key] ?? "")) update[key] = line === "" ? null : line;
  }

  if (form.publicZones.length === 1) errors.publicZones = t("onlinebooking.error.zonesOne");
  else if (form.publicZones.length > 10) errors.publicZones = t("onlinebooking.error.zonesMax");
  else if (!sameSet(form.publicZones, stored.publicZones ?? [])) update.publicZones = [...form.publicZones];

  if (form.showServiceNames !== (stored.showServiceNames ?? false)) update.showServiceNames = form.showServiceNames;
  if (form.waitlistEnabled !== (stored.waitlistEnabled ?? false)) update.waitlistEnabled = form.waitlistEnabled;

  const theme = parseTheme(form.theme, errors);
  if (theme && JSON.stringify(theme) !== JSON.stringify(compact(stored.theme)))
    update.theme = Object.keys(theme).length === 0 ? null : theme;

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, update };
}

export function embedSnippet(origin: string, key: string, followDark = false): string {
  const base = origin.trim().replace(/\/+$/, "");
  return `<iframe src="${base}/w/${key}${followDark ? "?scheme=auto" : ""}" title="Book a table" width="100%" height="640" style="border:0" loading="lazy" allow="clipboard-write"></iframe>`; // i18n-ok
}

/** The widget address as an origin without a trailing slash, or null when it is not one (http or https, no path). */
export function widgetOrigin(input: string): string | null {
  const t = input.trim().replace(/\/+$/, "");
  try {
    const u = new URL(t);
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.origin !== t) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** The recommended snippet: `embed.js` adds an iframe that follows the widget's height. */
export function scriptSnippet(origin: string, key: string, followDark = false): string {
  const base = origin.trim().replace(/\/+$/, "");
  return `<script src="${base}/w/embed.js" data-key="${key}"${followDark ? ' data-scheme="auto"' : ""} async></script>`;
}

/**
 * The contact the booking page shows beside the controller (C110): what the venue wrote for online booking, else the
 * public profile's address while it is published, else the public phone, else nothing. Mirrors the API's `controllerOf`.
 */
export function guestContact(written: string, profile: PublicProfile): string | null {
  const street = profile.publicProfileEnabled ? profile.street?.trim() : "";
  const city = [profile.postalCode?.trim(), profile.locality?.trim()].filter(Boolean).join(" ");
  const address = street ? [street, city].filter(Boolean).join(", ") : "";
  return written.trim() || address || profile.phone || null;
}
