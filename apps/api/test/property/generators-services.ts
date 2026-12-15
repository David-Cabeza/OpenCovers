// Generators for property 10 (services and the availability grid): a set of services as the database accepts them
// (any HH:MM from 00:00 to 24:00, so overlaps, overnight windows and 24-hour services all occur), a slot interval,
// and the orders the rows are stored in. Built on the shared service type; nothing here edits it.
import fc from "fast-check";
import { type ServiceConfig, timeOf } from "./generators";

/** Names whose alphabetical order differs from the order they are generated in, so a name tie-break shows. */
const NAMES = ["lunch", "brunch", "dinner", "apero", "late"] as const;

/** `HH:MM`, with the 1440th minute written as 24:00 (the database takes it, the API does not). */
const clock = (minute: number) => (minute === 1440 ? "24:00" : timeOf(minute));

const startArb = fc.oneof(
  // A few shared openings, so two services often open together and only the name tells them apart.
  { weight: 3, arbitrary: fc.constantFrom(0, 12 * 60, 13 * 60, 20 * 60) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 23 }).map((h) => h * 60) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 1439 }) },
);

const endArb = (start: number) =>
  fc.oneof(
    { weight: 4, arbitrary: fc.integer({ min: 0, max: 1440 }) },
    // An end equal to the start is a 24-hour service (serviceWindow adds a day).
    { weight: 1, arbitrary: fc.constant(start) },
    // A window crossing midnight by a little.
    { weight: 2, arbitrary: fc.integer({ min: 1, max: 360 }).map((n) => (start + n) % 1440) },
  );

const serviceArb = (name: string): fc.Arbitrary<ServiceConfig> =>
  startArb
    .chain((start) => fc.tuple(fc.constant(start), endArb(start)))
    .chain(([start, end]) =>
      fc
        .oneof(
          { weight: 3, arbitrary: fc.constant([1, 2, 3, 4, 5, 6, 7]) },
          { weight: 1, arbitrary: fc.subarray([1, 2, 3, 4, 5, 6, 7], { minLength: 1 }) },
        )
        .map((days) => ({ name, openStart: clock(start), openEnd: clock(end), days, minPartySize: null, maxPartySize: null })),
    );

/** 1 and 240 are the bounds the database takes; the middle ones are the ones venues use. */
export const intervalArb = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(5, 15, 15, 30, 45, 60, 90, 240) },
  { weight: 2, arbitrary: fc.integer({ min: 1, max: 240 }) },
  { weight: 1, arbitrary: fc.constantFrom(1, 240) },
);

export const servicesArb: fc.Arbitrary<ServiceConfig[]> = fc
  .uniqueArray(fc.constantFrom(...NAMES), { minLength: 2, maxLength: 5 })
  .chain((names) => fc.tuple(...names.map((n) => serviceArb(n))));

/** One service, for the check that its window is covered. */
export const oneServiceArb: fc.Arbitrary<ServiceConfig> = serviceArb("only").map((s) => ({ ...s, days: [1, 2, 3, 4, 5, 6, 7] }));

export type ServiceScenario = {
  timezone: string;
  interval: number;
  services: ServiceConfig[];
  /** The orders the rows are stored in besides the generated one: keys the services are sorted by. */
  orders: number[][];
  /** Days after a fixed Monday, so the weekday varies and the date never depends on today's. */
  dayOffset: number;
  /** Minutes of the day to ask for besides the starts of the grid. */
  minutes: number[];
  /** Which starts of the grid to ask for. */
  picks: number[];
};

export const serviceScenarioArb: fc.Arbitrary<ServiceScenario> = fc.record({
  timezone: fc.constantFrom("Europe/Madrid", "America/New_York", "Asia/Kolkata", "UTC"),
  interval: intervalArb,
  services: servicesArb,
  orders: fc.array(fc.array(fc.nat(), { minLength: 5, maxLength: 5 }), { minLength: 2, maxLength: 2 }),
  dayOffset: fc.integer({ min: 0, max: 6 }),
  minutes: fc.array(fc.integer({ min: 0, max: 1439 }), { minLength: 1, maxLength: 2 }),
  picks: fc.array(fc.nat(), { minLength: 2, maxLength: 3 }),
});

/** The services in the order a key list gives (ties by position), so every permutation is reachable and shrinks. */
export const orderedBy = <T>(items: T[], keys: number[]): T[] =>
  items
    .map((item, i) => ({ item, i, key: keys[i % keys.length]! }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.item);

/** A concurrent write plan for the feed: each writer does `rounds` creates (and modifies, cancels) on its own table. */
export type WritePlan = { writers: number; rounds: number; modify: boolean; cancel: boolean; nightOffset: number };
export const writePlanArb: fc.Arbitrary<WritePlan> = fc.record({
  writers: fc.integer({ min: 2, max: 6 }),
  rounds: fc.integer({ min: 1, max: 3 }),
  modify: fc.boolean(),
  cancel: fc.boolean(),
  nightOffset: fc.integer({ min: 0, max: 20 }),
});
