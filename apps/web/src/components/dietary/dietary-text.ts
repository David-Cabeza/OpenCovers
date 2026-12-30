import type { Translate } from "@/i18n";
import { ALLERGENS, DIETS, type DietaryValue } from "@/lib/dietary";

/** "Peanuts, Vegetarian, onion": all of a value, in the order of the buttons. */
export const dietaryList = (t: Translate, { allergens, diets, note }: DietaryValue): string =>
  [
    ...ALLERGENS.filter((code) => allergens.includes(code)).map((code) => t(`dietary.allergen.${code}`)),
    ...DIETS.filter((code) => diets.includes(code)).map((code) => t(`dietary.diet.${code}`)),
    note.trim(),
  ]
    .filter(Boolean)
    .join(", ");
