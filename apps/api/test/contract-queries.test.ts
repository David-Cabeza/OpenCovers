// The API checks a query against src/lib/contract-queries.ts, which is written from the contract. An old copy would hold
// the API to a contract that is no longer the one published.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GENERATED, readContract, render } from "../scripts/contract-queries";

describe("the query parameters the API reads from the contract", () => {
  it("are those of docs/contract/openapi.yaml", () => {
    expect(readFileSync(GENERATED, "utf8"), "run pnpm --filter @opencovers/api contract:queries").toBe(render(readContract()));
  });

  it("are not written while the API would not check all a schema says", () => {
    const contract = (schema: unknown) => ({ paths: { "/x": { get: { parameters: [{ name: "q", in: "query", schema }] } } } });
    expect(render(contract({ type: "string", minLength: 1 }))).toContain('"q": {"type":"string","minLength":1}');
    for (const schema of [{ type: "string", maxLength: 5 }, { type: "string", format: "uuid" }, { type: "boolean" }, { type: "integer" }]) {
      expect(() => render(contract(schema))).toThrow("teach src/lib/query.ts");
    }
  });
});
