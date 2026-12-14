// Generators for property 3 (availability agrees with create and modify): a venue, some bookings already on its books,
// and a few probes. Built on the shared venue configuration; nothing here edits it.
import fc from "fast-check";
import { type VenueConfig, venueConfigArb } from "./generators";

export type Prior = { dayOffset: number; minute: number; partySize: number; tables: number[] };
export type Probe = { dayOffset: number; partySize: number; zone: "" | "terrace" | undefined; slot: number; slotUnavailable: number; own?: boolean };
export type Scenario = { config: VenueConfig; prior: Prior[]; probes: Probe[]; target: number };

/** The venue as the property uses it: no per-guest cap (a probe's guest is new), and now and then no tables at all. */
const venueArb: fc.Arbitrary<VenueConfig> = fc
  .tuple(venueConfigArb, fc.nat(9))
  .map(([v, roll]) => ({ ...v, maxActivePerGuestPerDay: null, tables: roll === 0 ? [] : v.tables }));

const priorArb: fc.Arbitrary<Prior> = fc.record({
  dayOffset: fc.integer({ min: 0, max: 1 }),
  minute: fc.integer({ min: 0, max: 95 }).map((q) => q * 15),
  partySize: fc.integer({ min: 1, max: 9 }),
  // A named table in a third of the bookings: those hold tables the unnamed ones are searched around.
  tables: fc.oneof(
    { weight: 2, arbitrary: fc.constant<number[]>([]) },
    { weight: 1, arbitrary: fc.array(fc.nat(7), { minLength: 1, maxLength: 3 }) },
  ),
});

const probeArb: fc.Arbitrary<Probe> = fc.record({
  dayOffset: fc.integer({ min: 0, max: 1 }),
  // 0, 10 and 12 sit outside what a venue takes: availability and create must both say no (B221).
  partySize: fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 1, max: 9 }) }, { weight: 1, arbitrary: fc.constantFrom(0, 10, 12) }),
  zone: fc.constantFrom<"" | "terrace" | undefined>(undefined, undefined, "", "terrace"),
  slot: fc.nat(),
  slotUnavailable: fc.nat(),
});

export const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  config: venueArb,
  prior: fc.array(priorArb, { maxLength: 6 }),
  probes: fc.array(probeArb, { minLength: 1, maxLength: 3 }),
  target: fc.nat(),
});
