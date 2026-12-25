// The requests docs/contract/openapi.yaml describes, for a case that walks every operation. No YAML parser is a
// dependency of this package, so `parse` reads the part of YAML that file uses: block maps and lists, one-line flow
// values, and block text, which it drops.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type Node = { [key: string]: any };

function parse(source: string): Node {
  const lines = source.split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
  let at = 0;
  const indentOf = (line: string) => line.search(/\S/);

  function flow(text: string): unknown {
    if (text.startsWith("[")) return pieces(text).map(flow);
    if (text.startsWith("{")) return Object.fromEntries(pieces(text).map((piece) => [key(piece)[0], flow(key(piece)[1])]));
    return text.replace(/^(["'])(.*)\1$/, "$2");
  }
  /** The members of a one-line list or map, split at the commas that are not inside quotes or a nested one. */
  function pieces(text: string): string[] {
    const out = [""];
    let depth = 0;
    let quote = "";
    for (const char of text.slice(1, text.lastIndexOf(text[0] === "[" ? "]" : "}"))) {
      if (quote) quote = char === quote ? "" : quote;
      else if (/["']/.test(char) && /(^|:)\s*$/.test(out.at(-1)!)) quote = char;
      else if ("[{".includes(char)) depth += 1;
      else if ("]}".includes(char)) depth -= 1;
      if (char === "," && depth === 0 && !quote) out.push("");
      else out[out.length - 1] += char;
    }
    return out.map((piece) => piece.trim()).filter(Boolean);
  }
  function key(text: string): [string, string] {
    const match = /^(?:"([^"]*)"|([^\s:][^:]*))(?::(?:\s+(.*))?)?$/.exec(text);
    if (!match) throw new Error(`openapi.yaml: not a key: ${text}`);
    return [match[1] ?? match[2]!, (match[3] ?? "").trim()];
  }
  function block(indent: number): unknown {
    if (lines[at]!.trimStart().startsWith("- ")) {
      const list: unknown[] = [];
      while (at < lines.length && indentOf(lines[at]!) === indent && lines[at]!.trimStart().startsWith("- ")) {
        const item = lines[at]!.trim().slice(2);
        if (/^[\w$"-]+:(\s|$)/.test(item)) {
          lines[at] = " ".repeat(indent + 2) + item;
          list.push(block(indent + 2));
        } else {
          list.push(flow(item));
          at += 1;
        }
      }
      return list;
    }
    const map: Node = {};
    while (at < lines.length && indentOf(lines[at]!) === indent) {
      const [name, rest] = key(lines[at]!.trim());
      at += 1;
      const nested = at < lines.length && indentOf(lines[at]!) > indent;
      if (rest === "" && nested) map[name] = block(indentOf(lines[at]!));
      else {
        map[name] = flow(rest);
        // Block text, or a plain value that goes on in the next lines.
        while (at < lines.length && indentOf(lines[at]!) > indent) at += 1;
      }
    }
    return map;
  }
  return block(0) as Node;
}

const contract = parse(readFileSync(resolve(import.meta.dirname, "../../../../docs/contract/openapi.yaml"), "utf8"));

function resolved(node: Node): Node {
  if (!node.$ref) return node;
  const target = String(node.$ref).slice(2).split("/").reduce((at: Node | undefined, part) => at?.[part], contract);
  if (!target) throw new Error(`openapi.yaml: nothing at ${node.$ref}`);
  return resolved(target);
}

/** The schema with its references and `allOf` parts put together. */
function whole(schema: Node): Node {
  const { allOf = [], ...own } = resolved(schema);
  return [...allOf.map(whole), own].reduce(
    (sum, part) => ({
      ...sum,
      ...part,
      properties: { ...sum.properties, ...part.properties },
      required: [...(sum.required ?? []), ...(part.required ?? [])],
    }),
    {},
  );
}

const branches = (schema: Node): Node[] => [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])];

/** A value the schema takes, as far as its type, format, example and limits say. */
export function sample(node: Node): unknown {
  const schema = whole(node);
  if (schema.example !== undefined && schema.type === "string") return schema.example;
  if (schema.enum) return schema.enum[0];
  if (branches(schema).length > 0) return sample(branches(schema)[0]!);
  if (schema.type === "integer" || schema.type === "number") return Number(schema.minimum ?? 1) || 1;
  if (schema.type === "boolean") return true;
  if (schema.type === "array") return [sample(schema.items)];
  if (schema.type === "object") {
    return Object.fromEntries((schema.required as string[]).map((name) => [name, sample(schema.properties[name])]));
  }
  if (schema.format === "date") return "2030-06-01";
  if (schema.format === "date-time") return "2030-06-01T12:00:00.000Z";
  if (schema.format === "uuid") return "00000000-0000-4000-8000-000000000000";
  return "a";
}

/** Every value of `node` with `text` in one of its texts, a nested one, one of a list and a closed list's included. */
export function withTextIn(node: Node, text: string): { at: string; value: unknown }[] {
  const schema = whole(node);
  if (branches(schema).length > 0) return branches(schema).flatMap((branch) => withTextIn(branch, text));
  if (schema.type === "string") return [{ at: "", value: text }];
  if (schema.type === "array") return withTextIn(schema.items, text).map(({ at, value }) => ({ at: `[]${at}`, value: [value] }));
  if (schema.type !== "object") return [];
  const rest = sample(schema) as Node;
  return Object.entries(schema.properties as Node).flatMap(([name, property]) =>
    withTextIn(property, text).map(({ at, value }) => ({ at: `.${name}${at}`, value: { ...rest, [name]: value } })),
  );
}

export interface Operation {
  method: string;
  path: string;
  parameters: { name: string; in: string; required: boolean; schema: Node }[];
  /** The schema of its JSON body, when it takes one. */
  body?: Node;
}

/** Every operation under `/v1`. The widget's pages, at the root, have their own `servers`. */
export const operations: Operation[] = Object.entries(contract.paths as Node)
  .filter(([, item]) => !item.servers)
  .flatMap(([path, item]) =>
    ["get", "put", "post", "delete", "patch"]
      .filter((method) => item[method])
      .map((method) => ({
        method: method.toUpperCase(),
        path: `/v1${path}`,
        parameters: [...(item.parameters ?? []), ...(item[method].parameters ?? [])]
          .map(resolved)
          .map((p) => ({ name: p.name, in: p.in, required: p.required === "true", schema: p.schema })),
        body: item[method].requestBody?.content?.["application/json"]?.schema,
      })),
  );
