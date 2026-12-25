// One parser for JSON request bodies: a route lists its fields with a check each, and gets back the typed values or a
// refusal. A body that is not a JSON object, a field that fails its check, and a field the route does not list all
// refuse, so the route answers `invalid_request` and writes nothing. `checkFields` also names what was wrong.

export const INVALID: unique symbol = Symbol("invalid");

/**
 * Parses one field. `undefined` is a field left out. Returns the value to use, or INVALID. `fields` is set on a nested
 * object and `inside` on a check that names what it refuses below the field, so a failure there can be named. `allowed` is
 * set on a closed list whose values the refusal says.
 */
export type Check<T> = ((value: unknown) => T | typeof INVALID) & {
  fields?: Fields;
  inside?: (value: unknown) => FieldProblem[];
  allowed?: readonly string[];
};

export type Fields = { [name: string]: Check<unknown> };

export type Parsed<F extends Fields> = { [K in keyof F]: Exclude<ReturnType<F[K]>, typeof INVALID> };

/** `unchangeable` is a field a write does not change (ADR-0029). No route uses it today. */
export type Problem = "unknown" | "missing" | "invalid" | "unchangeable";

export interface FieldProblem {
  path: string;
  problem: Problem;
  /** The values that are taken, when they are a closed list. */
  allowed?: readonly string[];
}

/**
 * `fields` is empty when the body is not a JSON object, so there is no field to name. It holds one more than `MAX_REPORTED`
 * when there are more, so the refusal can say so.
 */
export type Checked<T> = { ok: true; value: T } | { ok: false; fields: FieldProblem[] };

// An unknown name that is not a plain identifier reads "?", so text sent as a key (a contact, a note) never comes back.
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
/** How many problems a refusal names. */
export const MAX_REPORTED = 20;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const reported = (name: string) => (NAME.test(name) ? name : "?");

/** `body` as a plain object, or null when it is anything else (an array, a scalar, nothing). */
export const asRecord = (body: unknown): Record<string, unknown> | null => (isObject(body) ? body : null);

/** Checks every field of `body` against `fields` and names each one that fails or is not listed. */
export function checkFields<F extends Fields>(body: unknown, fields: F): Checked<Parsed<F>> {
  if (!isObject(body)) return { ok: false, fields: [] };
  const problems: FieldProblem[] = Object.keys(body)
    .filter((key) => !Object.hasOwn(fields, key))
    .map((key) => ({ path: reported(key), problem: "unknown" }));
  const out: Record<string, unknown> = {};
  for (const [key, check] of Object.entries(fields)) {
    const present = Object.hasOwn(body, key);
    const raw = present ? body[key] : undefined;
    const value = check(raw);
    if (value !== INVALID) {
      out[key] = value;
      continue;
    }
    const inner = check.fields && isObject(raw) ? checkFields(raw, check.fields) : undefined;
    const below = inner && !inner.ok ? inner.fields : (check.inside?.(raw) ?? []);
    if (below.length > 0) problems.push(...below.map((f) => ({ ...f, path: `${key}.${f.path}` })));
    else problems.push({ path: key, problem: present ? "invalid" : "missing", ...(check.allowed && { allowed: check.allowed }) });
  }
  if (problems.length > 0) return { ok: false, fields: problems.slice(0, MAX_REPORTED + 1) };
  return { ok: true, value: out as Parsed<F> };
}

/** The same check for a route that names nothing: null when `body` is not a plain object or any field fails. */
export function parseFields<F extends Fields>(body: unknown, fields: F): Parsed<F> | null {
  const checked = checkFields(body, fields);
  return checked.ok ? checked.value : null;
}

/** Reads the request's JSON body and parses it. A missing, empty or malformed body is null. */
export async function parseBody<F extends Fields>(req: { json(): Promise<unknown> }, fields: F): Promise<Parsed<F> | null> {
  const body = await req.json().catch(() => undefined);
  return parseFields(body, fields);
}

/** The escape a JSON text holds a NUL as. Behind an odd backslash it is the six characters, typed by someone. */
const NUL_IN_JSON = /(?<!\\)(?:\\\\)*\\u0000/;

/** Whether a request holds a NUL in its query or in any text of its JSON body, a name included (C61). */
export function holdsNul(url: string, body: string): boolean {
  const query = url.indexOf("?");
  return (query !== -1 && url.includes("%00", query)) || NUL_IN_JSON.test(body);
}

/** The fields of a body that hold a NUL, named as `checkFields` names them: only those of `guest` have an inner name. */
export function fieldsWithNul(body: string): FieldProblem[] {
  const within = (value: Record<string, unknown>, at: string): FieldProblem[] =>
    Object.entries(value)
      .filter(([name, inner]) => NUL_IN_JSON.test(JSON.stringify({ [name]: inner })))
      .flatMap(([name, inner]) =>
        at + name === "guest" && isObject(inner)
          ? within(inner, "guest.")
          : [{ path: at + reported(name), problem: "invalid" as const }],
      );
  try {
    return within(asRecord(JSON.parse(body)) ?? {}, "").slice(0, MAX_REPORTED);
  } catch {
    return [];
  }
}

/** For a write that takes no field: an empty body and `{}` pass. */
export async function checkNoFields(req: { text(): Promise<string>; json(): Promise<unknown> }): Promise<Checked<unknown>> {
  if ((await req.text()).trim() === "") return { ok: true, value: {} };
  return checkFields(await req.json().catch(() => undefined), {});
}

/** A nested object with its own field list, which may be left out. */
export const optionalObject = <F extends Fields>(fields: F): Check<Parsed<F> | undefined> =>
  Object.assign((value: unknown) => (value === undefined ? undefined : (parseFields(value, fields) ?? INVALID)), { fields });

const unknownNames = (value: unknown, names: readonly string[], at = ""): FieldProblem[] =>
  isObject(value)
    ? Object.keys(value)
        .filter((key) => !names.includes(key))
        .map((key) => ({ path: at + reported(key), problem: "unknown" }))
    : [];

/**
 * `check` for an object, or a list of objects, that may hold `names` and nothing else. Another name fails the field and
 * is reported, in a list as `0.name`.
 */
export function holding<T>(names: readonly string[], check: Check<T>): Check<T> {
  const inside = (value: unknown) =>
    Array.isArray(value)
      ? value.flatMap((row, i) => unknownNames(row, names, `${i}.`))
      : unknownNames(value, names);
  return Object.assign((value: unknown) => (inside(value).length > 0 ? INVALID : check(value)), { inside });
}

/** An integer from `min` to `max`. */
export const integer =
  (min: number, max: number): Check<number> =>
  (value) =>
    Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : INVALID;

/** A string of at most `max` characters that matches `pattern` when one is given. */
export const text =
  (max: number, pattern?: RegExp): Check<string> =>
  (value) =>
    typeof value === "string" && value.length <= max && (pattern === undefined || pattern.test(value)) ? value : INVALID;

/** One of `values`. */
export const oneOf =
  <T extends string>(values: readonly T[]): Check<T> =>
  (value) =>
    (values as readonly unknown[]).includes(value) ? (value as T) : INVALID;

/** The field may be left out. `null` still goes to `check`, which refuses it unless it takes `null`. */
export const optional =
  <T>(check: Check<T>): Check<T | undefined> =>
  (value) =>
    value === undefined ? undefined : check(value);
