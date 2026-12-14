// C100: nightOf in the repeated hour of the autumn clock change. Pins today's behaviour so a change shows up.
import { describe, expect, it } from "vitest";
import { localDateTime, nightOf } from "../src/lib/time";

const ZONE = "Europe/Madrid";
// 2025-10-26: at 03:00 summer time (01:00Z) the clock goes back to 02:00, so 02:00 to 02:59 happens twice.
const FIRST_PASS = new Date("2025-10-26T00:45:00Z"); // 02:45 CEST
const SECOND_PASS = new Date("2025-10-26T01:10:00Z"); // 02:10 CET, 25 minutes later

describe("C100: the night in the repeated hour", () => {
  it("reads the local clock of the two instants of the example", () => {
    expect(localDateTime(FIRST_PASS, ZONE)).toEqual({ date: "2025-10-26", time: "02:45" });
    expect(localDateTime(SECOND_PASS, ZONE)).toEqual({ date: "2025-10-26", time: "02:10" });
  });

  it("with a 02:30 day change, a later instant can read an earlier night", () => {
    expect(nightOf(FIRST_PASS, "02:30", ZONE)).toBe("2025-10-26");
    expect(nightOf(SECOND_PASS, "02:30", ZONE)).toBe("2025-10-25");
    expect(SECOND_PASS.getTime()).toBeGreaterThan(FIRST_PASS.getTime());
  });

  it("with the default 05:00 the same instants both read the 25th", () => {
    expect(nightOf(FIRST_PASS, "05:00", ZONE)).toBe("2025-10-25");
    expect(nightOf(SECOND_PASS, "05:00", ZONE)).toBe("2025-10-25");
  });
});
