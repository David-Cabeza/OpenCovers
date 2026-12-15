// Generators for property 8 (an erased value is nowhere): histories of bookings, merges, erasures and retention over a
// handful of invented people. A command names its target by an index the runner takes modulo what exists, so a shrunk
// history stays meaningful.
import fc from "fast-check";

export type ErasedValueCommand =
  | { kind: "book"; person: number; when: "old" | "recent"; note: boolean; diet: boolean; typed: "plain" | "loud" }
  | { kind: "merge"; from: number; to: number }
  | { kind: "unmerge"; person: number }
  | { kind: "erase"; person: number; by: "guest" | "contact" }
  | { kind: "cancel"; target: number }
  | { kind: "modify"; target: number; field: "commentary" | "dietary" }
  | { kind: "wait"; person: number }
  | { kind: "retention"; at: "mid" | "late" };

export const PEOPLE = 3;

const person = fc.integer({ min: 0, max: PEOPLE - 1 });

export const erasedValueCommandArb: fc.Arbitrary<ErasedValueCommand> = fc.oneof(
  {
    weight: 8,
    arbitrary: fc.record({
      kind: fc.constant("book" as const),
      person,
      when: fc.constantFrom("old" as const, "recent" as const),
      note: fc.boolean(),
      diet: fc.boolean(),
      typed: fc.constantFrom("plain" as const, "loud" as const),
    }),
  },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("merge" as const), from: person, to: person }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("unmerge" as const), person }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("erase" as const), person, by: fc.constantFrom("guest" as const, "contact" as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("cancel" as const), target: fc.nat() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("modify" as const), target: fc.nat(), field: fc.constantFrom("commentary" as const, "dietary" as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("wait" as const), person }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("retention" as const), at: fc.constantFrom("mid" as const, "late" as const) }) },
);

export type ErasedValueScenario = {
  /** Whether each person is known by a phone number (true) or an email address (false). */
  phones: boolean[];
  commands: ErasedValueCommand[];
};

const book = (p: number, when: "old" | "recent" = "recent"): ErasedValueCommand => ({ kind: "book", person: p, when, note: true, diet: true, typed: "plain" });

/**
 * Starts a history on the shapes the rule is most likely to break on, then lets the random commands run on from there:
 * a guest merged and booking again with the old contact (B242), a merge followed by a rectification, a booking old
 * enough for retention. Without them a short random history seldom reaches a merge followed by a booking.
 */
const STORIES: ErasedValueCommand[][] = [
  [],
  [book(0), book(1), { kind: "merge", from: 0, to: 1 }, book(0)],
  [book(0), book(1), { kind: "merge", from: 0, to: 1 }, book(0), book(1)],
  [book(0, "old"), book(1, "old"), { kind: "merge", from: 1, to: 0 }, { kind: "modify", target: 0, field: "commentary" }, book(1, "old")],
  [book(0), book(1), book(2), { kind: "merge", from: 0, to: 2 }, { kind: "merge", from: 1, to: 2 }, book(1)],
  [book(0, "old"), book(1), { kind: "wait", person: 0 }, { kind: "merge", from: 0, to: 1 }],
];

export const erasedValueScenarioArb = (maxLength: number): fc.Arbitrary<ErasedValueScenario> =>
  fc
    .record({
      phones: fc.array(fc.boolean(), { minLength: PEOPLE, maxLength: PEOPLE }),
      story: fc.constantFrom(...STORIES),
      commands: fc.array(erasedValueCommandArb, { minLength: 2, maxLength }),
    })
    .map(({ phones, story, commands }) => ({ phones, commands: [...story, ...commands] }));
