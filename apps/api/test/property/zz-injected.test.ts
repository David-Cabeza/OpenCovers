import fc from "fast-check";
import { it } from "vitest";
import { check } from "./config.js";

it("injected failure (throwaway)", async () => {
  await check(fc.property(fc.integer({ min: 0, max: 100 }), (n) => n < 10), 5);
});
