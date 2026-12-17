import { RECONFIRMATIONS, type Reconfirmation } from "../db/stored-types";
export { RECONFIRMATIONS, type Reconfirmation };

export function isReconfirmation(value: unknown): value is Reconfirmation {
  return typeof value === "string" && (RECONFIRMATIONS as readonly string[]).includes(value);
}

export function reconfirmationColumns(reconfirmation: Reconfirmation) {
  return {
    reconfirmation,
    reconfirmationRecordedAt: reconfirmation === "none" ? null : new Date(),
  };
}
