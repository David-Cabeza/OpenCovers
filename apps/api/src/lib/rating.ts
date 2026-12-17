import type { Rating } from "../db/stored-types";
export type { Rating };

export function isRating(value: unknown): value is Rating {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
}

export function ratingColumns(rating: Rating | null) {
  return {
    rating,
    ratingRecordedAt: rating === null ? null : new Date(),
  };
}
