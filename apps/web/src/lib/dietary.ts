import type { Translate } from "@/i18n";

/** The 14 allergens of Regulation (EU) No 1169/2011, Annex II, in its order (ADR-0027, C82). */
export const ALLERGENS = [
  "gluten", "crustaceans", "eggs", "fish", "peanuts", "soybeans", "milk",
  "nuts", "celery", "mustard", "sesame", "sulphites", "lupin", "molluscs",
] as const;
export const DIETS = ["vegetarian", "vegan", "halal", "kosher"] as const;
export const DIETARY_NOTE_MAX = 200;
/** The id of the consent text the staff read to the guest: docs/contract/dietary-consent-text.md (ADR-0046). */
export const CONSENT_VERSION = "2026-12-a";

export type Allergen = (typeof ALLERGENS)[number];
export type Diet = (typeof DIETS)[number];

export interface DietaryValue {
  allergens: Allergen[];
  diets: Diet[];
  note: string;
}

/** What a write sends. `consented` is the writer's word that the guest agreed, `consentVersion` names the text they were read. */
export interface DietaryInput extends DietaryValue {
  consented: true;
  consentVersion: string;
}

/** What a reservation carries. A reservation with nothing recorded has none, which never means "no allergies". A value written before the id existed reads null. */
export interface Dietary extends DietaryValue {
  consented: true;
  consentVersion: string | null;
  recordedAt: string;
  recordedBy: string | null;
}

/** What a form holds. */
export interface DietaryDraft extends DietaryValue {
  consented: boolean;
}

/** What saving a draft does to the stored value. */
export type DietaryChange =
  | { kind: "unchanged" }
  | { kind: "clear" }
  | { kind: "needsConsent" }
  | { kind: "set"; value: DietaryInput };

/** The tick is never copied from the stored value: each person who writes gives their own. */
export function draftFrom(stored?: Dietary): DietaryDraft {
  return { allergens: stored?.allergens ?? [], diets: stored?.diets ?? [], note: stored?.note ?? "", consented: false };
}

export const isEmptyDietary = (value: DietaryValue): boolean =>
  value.allergens.length === 0 && value.diets.length === 0 && value.note.trim() === "";

/** Allergens or free text can hurt the guest if missed. A diet alone is a preference. */
export const isAllergyRisk = (value: DietaryValue): boolean => value.allergens.length > 0 || value.note !== "";

const sameCodes = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((code) => b.includes(code));

/** Whether what a write sent is what the booking has. `null` deletes. */
export const isRecorded = (sent: DietaryValue | null, stored?: Dietary): boolean =>
  sent === null ? !stored : dietaryChange({ ...sent, consented: false }, stored).kind === "unchanged";

export function dietaryChange(draft: DietaryDraft, stored?: Dietary): DietaryChange {
  if (isEmptyDietary(draft)) return stored ? { kind: "clear" } : { kind: "unchanged" };
  const note = draft.note.trim();
  if (stored && note === stored.note && sameCodes(draft.allergens, stored.allergens) && sameCodes(draft.diets, stored.diets)) {
    return { kind: "unchanged" };
  }
  if (!draft.consented) return { kind: "needsConsent" };
  return {
    kind: "set",
    value: {
      allergens: ALLERGENS.filter((code) => draft.allergens.includes(code)),
      diets: DIETS.filter((code) => draft.diets.includes(code)),
      note,
      consented: true,
      consentVersion: CONSENT_VERSION,
    },
  };
}

/** "Peanuts, Vegetarian, onion": all of a value, in the order of the buttons. */
export const dietaryList = (t: Translate, { allergens, diets, note }: DietaryValue): string =>
  [
    ...ALLERGENS.filter((code) => allergens.includes(code)).map((code) => t(`dietary.allergen.${code}`)),
    ...DIETS.filter((code) => diets.includes(code)).map((code) => t(`dietary.diet.${code}`)),
    note.trim(),
  ]
    .filter(Boolean)
    .join(", ");
