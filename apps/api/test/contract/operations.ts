// The operations of docs/contract/openapi.yaml with their query parameters, for a case that walks them all: a new one is
// walked from the day it is documented, and one that is not documented fails test/contract-routes.test.ts. One marked
// `x-planned` is specified and not built, so no engine answers it yet.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

type Node = { [key: string]: any };

const contract: Node = parse(readFileSync(resolve(import.meta.dirname, "../../../../docs/contract/openapi.yaml"), "utf8"));

const resolved = (node: Node): Node =>
  node.$ref ? resolved(node.$ref.slice(2).split("/").reduce((at: Node, part: string) => at[part], contract)) : node;

export interface Operation {
  method: string;
  path: string;
  /** A page or a file of the widget, at the root and not under `/v1`. */
  isPage: boolean;
  /** The statuses the contract lists for its answer. */
  answers: string[];
  query: { name: string; required: boolean; repeats: boolean; schema: Node }[];
}

export const operations: Operation[] = Object.entries(contract.paths as Node).flatMap(([path, item]) =>
  ["get", "put", "post", "delete", "patch"]
    .filter((method) => item[method] && !item[method]["x-planned"])
    .map((method) => ({
      method: method.toUpperCase(),
      path: item.servers ? path : `/v1${path}`,
      isPage: Boolean(item.servers),
      answers: Object.keys(item[method].responses),
      query: [...(item.parameters ?? []), ...(item[method].parameters ?? [])]
        .map(resolved)
        .filter((p) => p.in === "query")
        .map((p) => {
          const schema = resolved(p.schema);
          const repeats = schema.type === "array";
          return { name: p.name, required: p.required === true, repeats, schema: repeats ? resolved(schema.items) : schema };
        }),
    })),
);
