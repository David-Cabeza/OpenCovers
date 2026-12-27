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
  | { kind: "seat"; target: number }
  | { kind: "correct"; target: number; person: number; what: "name" | "contact" | "both" }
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
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("seat" as const), target: fc.nat() }) },
  {
    weight: 6,
    arbitrary: fc.record({
      kind: fc.constant("correct" as const),
      target: fc.nat(),
      person,
      what: fc.constantFrom("name" as const, "contact" as const, "both" as const),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("retention" as const), at: fc.constantFrom("mid" as const, "late" as const) }) },
);

export type ErasedValueScenario = {
  /** Whether each person is known by a phone number (true) or an email address (false). */
  phones: boolean[];
  commands: ErasedValueCommand[];
};

const book = (p: number, when: "old" | "recent" = "recent"): ErasedValueCommand => ({ kind: "book", person: p, when, note: true, diet: true, typed: "plain" });
const correct = (target: number, p: number, what: "name" | "contact" | "both" = "both"): ErasedValueCommand => ({ kind: "correct", target, person: p, what });
const merge = (from: number, to: number): ErasedValueCommand => ({ kind: "merge", from, to });

/**
 * Starts a history on the shapes the rule is most likely to break on, then lets the random commands run on from there:
 * a guest merged and booking again with the old contact (B242), a merge followed by a rectification, a booking old
 * enough for retention, a contact corrected after a seat or a merge. Without them a short random history seldom
 * reaches a merge followed by a booking.
 */
export const STORIES: ErasedValueCommand[][] = [
  [],
  [book(0), book(1), { kind: "merge", from: 0, to: 1 }, book(0)],
  [book(0), book(1), { kind: "merge", from: 0, to: 1 }, book(0), book(1)],
  [book(0, "old"), book(1, "old"), { kind: "merge", from: 1, to: 0 }, { kind: "modify", target: 0, field: "commentary" }, book(1, "old")],
  [book(0), book(1), book(2), { kind: "merge", from: 0, to: 2 }, { kind: "merge", from: 1, to: 2 }, book(1)],
  [book(0, "old"), book(1), { kind: "wait", person: 0 }, { kind: "merge", from: 0, to: 1 }],
  // The nightly run found this one (seed 504758816): the booking made while merged kept its name and contact.
  [book(0), book(1), merge(1, 0), book(1), { kind: "unmerge", person: 1 }],
  // ADR-0065: the contact of a booking changes after it came from the waitlist, or after a merge moved it.
  [{ kind: "wait", person: 0 }, { kind: "seat", target: 0 }, correct(0, 1)],
  [book(0), book(0), correct(0, 1), correct(1, 1)],
  [book(0), book(1), merge(0, 1), correct(0, 1), { kind: "unmerge", person: 0 }],
  [book(0), book(1), book(2), merge(0, 1), merge(1, 2), correct(2, 0), { kind: "unmerge", person: 1 }],
  // Two people on one contact, and the one whose name the record says is corrected away from it.
  [book(1), book(1), correct(0, 2, "contact")],
  [book(1), book(1), correct(0, 1, "name"), correct(0, 2, "contact")],
  [book(1), book(0), merge(0, 1), correct(0, 2, "contact")],
];

export const erasedValueScenarioArb = (maxLength: number): fc.Arbitrary<ErasedValueScenario> =>
  fc
    .record({
      phones: fc.array(fc.boolean(), { minLength: PEOPLE, maxLength: PEOPLE }),
      story: fc.constantFrom(...STORIES),
      commands: fc.array(erasedValueCommandArb, { minLength: 2, maxLength }),
    })
    .map(({ phones, story, commands }) => ({ phones, commands: [...story, ...commands] }));
