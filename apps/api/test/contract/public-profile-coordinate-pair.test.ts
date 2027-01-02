import { describe, expect, it } from "vitest";
import { newVenue } from "./kit";

describe("public profile coordinates", () => {
  it("refuses latitude without longitude and changes nothing", async () => {
    const venue = await newVenue({ services: [], tables: [] });
    const before = (await venue.asAdmin("/public-profile")).body;

    const reply = await venue.asAdmin("/public-profile", { method: "PUT", body: { latitude: 40.4168 } });

    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({ code: "public_profile_incomplete", retryable: false });
    expect((await venue.asAdmin("/public-profile")).body).toEqual(before);
  });
});
