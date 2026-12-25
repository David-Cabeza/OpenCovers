// What the address of a request may carry (C155). The parameters of each operation come from the contract, so a route
// declares none here: a name the operation does not take, a value its schema does not take, a required one left out and
// one sent twice are all refused.

import { checkFields, INVALID, type Check, type Checked, type Fields } from "./body";
import { CONTRACT_QUERIES } from "./contract-queries";
import { isCalendarDate } from "./time";

export interface QueryParameter {
  type: "integer" | "string";
  format?: "date";
  enum?: string[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  required?: boolean;
  /** It may be sent more than once, each time with one value. */
  repeats?: boolean;
}

const WHOLE_NUMBER = /^(0|[1-9]\d*)$/;

function takes(parameter: QueryParameter, value: string): boolean {
  const { type, format, pattern, minimum = 0, maximum = Number.MAX_SAFE_INTEGER, minLength = 0 } = parameter;
  if (type === "integer") return WHOLE_NUMBER.test(value) && Number(value) >= minimum && Number(value) <= maximum;
  if (parameter.enum && !parameter.enum.includes(value)) return false;
  if (format === "date" && !isCalendarDate(value)) return false;
  return value.length >= minLength && (pattern === undefined || new RegExp(pattern).test(value));
}

/** Checks every value sent under one name. */
const checkOf = (parameter: QueryParameter): Check<unknown> =>
  Object.assign(
    (values: unknown) => {
      if (values === undefined) return parameter.required ? INVALID : undefined;
      const sent = values as string[];
      return (parameter.repeats || sent.length === 1) && sent.every((value) => takes(parameter, value)) ? sent : INVALID;
    },
    { allowed: parameter.enum },
  );

const FIELDS = new Map<string, Fields>(
  Object.entries(CONTRACT_QUERIES).map(([operation, parameters]) => [
    operation,
    Object.fromEntries(Object.entries(parameters).map(([name, parameter]) => [name, checkOf(parameter)])),
  ]),
);

/** Of a query, `?` included. An address that asks for something the contract has is far shorter. */
const MAX_LENGTH = 4096;

/** False for bytes that are not UTF-8. A `%` that escapes nothing is itself. */
function isUtf8(query: string): boolean {
  try {
    decodeURIComponent(query.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks the query of `url` for the route `method` and `path` (`/v1/venues/:venueId/agenda`). `fields` is empty when it
 * is too long or is not text: it is refused whole, before its parameters are told apart.
 */
export function checkQuery({ method, path }: { method: string; path: string }, url: string): Checked<unknown> {
  const address = new URL(url);
  if (address.search.length > MAX_LENGTH || !isUtf8(address.search)) return { ok: false, fields: [] };
  // Read only now, since `searchParams` splits and decodes as it is asked for. Not Hono's own reading, which drops a
  // parameter named `__proto__`. One pass: asking for each name in turn would read the whole address again every time.
  const sent = new Map<string, string[]>();
  for (const [name, value] of address.searchParams) {
    const values = sent.get(name);
    if (values) values.push(value);
    else sent.set(name, [value]);
  }
  return checkFields(Object.fromEntries(sent), FIELDS.get(`${method} ${path.replace(/:\w+/g, "{}")}`) ?? {});
}
