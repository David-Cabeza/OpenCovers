// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fingerprint, problems } from "./features.mjs";

const data = JSON.parse(readFileSync(new URL("../features.json", import.meta.url), "utf8"));
const status = JSON.parse(readFileSync(new URL("../status.json", import.meta.url), "utf8"));

describe("feature cards", () => {
  it("tells every area of status.json, as it stands today", () => {
    expect(problems()).toEqual([]);
  });

  it("fails when status.json gains something the cards have not been reviewed against", () => {
    const changed = structuredClone(status);
    changed.areas[0].es.works += " Algo nuevo.";
    expect(fingerprint(changed.areas[0])).not.toBe(fingerprint(status.areas[0]));
    expect(problems(data, changed).join()).toContain(changed.areas[0].id);
  });
});
