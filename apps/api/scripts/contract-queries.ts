// Writes src/lib/contract-queries.ts: the query parameters docs/contract/openapi.yaml gives each operation under /v1.
// The image does not carry the contract, so the API reads this copy. test/contract-queries.test.ts fails when it is old.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import type { QueryParameter } from "../src/lib/query";

const API = resolve(import.meta.dirname, "..");
export const GENERATED = resolve(API, "src/lib/contract-queries.ts");

type Node = { [key: string]: any };

const TAKEN = ["type", "format", "enum", "pattern", "minimum", "maximum", "minLength"];
const SAYS_NOTHING_OF_A_VALUE = ["description", "example", "default"];

/** Throws on a schema `lib/query.ts` does not check whole, so the contract never says more than the API holds to. */
function parameterOf(schema: Node, required: boolean, at: string): QueryParameter {
  const unknown = Object.keys(schema).filter((key) => ![...TAKEN, ...SAYS_NOTHING_OF_A_VALUE].includes(key));
  const whole = schema.type === "integer" && schema.minimum >= 0;
  const text = schema.type === "string" && (schema.format === undefined || schema.format === "date");
  if (unknown.length > 0 || !(whole || text)) {
    throw new Error(`${at}: teach src/lib/query.ts this schema first: ${JSON.stringify(schema)}`);
  }
  return {
    ...Object.fromEntries(TAKEN.filter((key) => schema[key] !== undefined).map((key) => [key, schema[key]])),
    ...(required ? { required } : {}),
  } as QueryParameter;
}

export function render(contract: Node): string {
  const resolved = (node: Node): Node =>
    node.$ref ? resolved(node.$ref.slice(2).split("/").reduce((at: Node, part: string) => at[part], contract)) : node;
  const lines: string[] = [];
  for (const [path, item] of Object.entries(contract.paths as Node)) {
    // The widget's pages, at the root, have their own `servers`: they take whatever a link carries (C155).
    if (item.servers) continue;
    for (const method of ["get", "put", "post", "delete", "patch"].filter((name) => item[name])) {
      const query = [...(item.parameters ?? []), ...(item[method].parameters ?? [])].map(resolved).filter((p) => p.in === "query");
      if (query.length === 0) continue;
      const operation = `${method.toUpperCase()} /v1${path.replace(/\{[^}]+\}/g, "{}")}`;
      lines.push(`  ${JSON.stringify(operation)}: {`);
      for (const { name, required, schema } of query) {
        const list = resolved(schema).type === "array";
        const one = resolved(list ? resolved(schema).items : schema);
        const parameter = { ...parameterOf(one, required === true, `${operation} ${name}`), ...(list ? { repeats: true } : {}) };
        lines.push(`    ${JSON.stringify(name)}: ${JSON.stringify(parameter)},`);
      }
      lines.push("  },");
    }
  }
  return [
    "// Written from docs/contract/openapi.yaml by `pnpm --filter @opencovers/api contract:queries`. Do not edit.",
    'import type { QueryParameter } from "./query";',
    "",
    "/** The query parameters of each operation that takes any. An operation that is not here takes none. */",
    "export const CONTRACT_QUERIES: Record<string, Record<string, QueryParameter>> = {",
    ...lines,
    "};",
    "",
  ].join("\n");
}

export const readContract = (): Node => parse(readFileSync(resolve(API, "../../docs/contract/openapi.yaml"), "utf8"));

if (process.argv[1] === import.meta.filename) writeFileSync(GENERATED, render(readContract()));
