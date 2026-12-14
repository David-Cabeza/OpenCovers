// Generators for the idempotency property (plan 4.5, property 4): the shared commands plus the two things that
// property needs and the shared stream lacks, a modify that changes nothing (H2) and a key reused for another request.
import fc from "fast-check";
import { type Command, type VenueConfig, commandArb } from "./generators";

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * A minute of the day inside one of the venue's services, on a half hour, picked by `n`. The shared stream draws any
 * minute, so most of its creates are refused as outside hours and a property built on it would replay almost nothing.
 */
export function openMinute(config: VenueConfig, n: number): number {
  const s = config.services[n % config.services.length]!;
  const start = minutesOf(s.openStart);
  const length = (minutesOf(s.openEnd) - start + 1440) % 1440 || 1440;
  const slots = Math.max(1, Math.floor((length - 30) / 30));
  return (start + 30 * (Math.floor(n / 3) % slots)) % 1440;
}

export type IdemCommand =
  | Command
  /** A modify that sends the reservation's current value of one field: answers 200, writes nothing, must still store its key. */
  | { kind: "noop"; target: number; field: "partySize" | "time" | "date" }
  /** A key already used, sent again on a request that is not the one it was used for. */
  | { kind: "reuse"; target: number; how: "other_reservation" | "other_kind" };

export const idemCommandArb: fc.Arbitrary<IdemCommand> = fc.oneof(
  { weight: 10, arbitrary: commandArb },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("noop" as const), target: fc.nat(), field: fc.constantFrom("partySize", "time", "date") }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("reuse" as const), target: fc.nat(), how: fc.constantFrom("other_reservation", "other_kind") }) },
);

export const idemCommandsArb = (maxLength: number): fc.Arbitrary<IdemCommand[]> => fc.array(idemCommandArb, { minLength: 1, maxLength });
