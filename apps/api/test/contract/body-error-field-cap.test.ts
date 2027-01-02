import { describe, expect, it } from "vitest";
import { daysAhead, newVenue } from "./kit";

describe("invalid request field details", () => {
  it("names at most 20 fields of a body and says when there are more", async () => {
    const venue = await newVenue({ services: [], tables: [] });
    const unknown = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`field${String(i).padStart(2, "0")}`, true]));

    const reply = await venue.post("/reservations", {
      date: daysAhead(10),
      time: "21:00",
      partySize: 2,
      ...unknown,
    });

    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ code: "invalid_request", retryable: false });
    expect(reply.body.details.fields).toHaveLength(20);
    expect(reply.body.details.fields.map((field: { path: string }) => field.path)).toEqual(Object.keys(unknown).slice(0, 20));
    expect(reply.body.message).toMatch(/more/i);
  });
});
