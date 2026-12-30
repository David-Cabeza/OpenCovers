import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CancelReservationDialog } from "@/components/reservation/cancel-reservation-dialog";
import type { Reservation } from "@/lib/api";
import { useUiStore } from "@/stores/ui-store";
import { renderWithApp, resetApiMocks } from "@/test/mock-api";

const dietary: NonNullable<Reservation["dietary"]> = {
  allergens: ["nuts"],
  diets: [],
  note: "",
  consentVersion: null,
  consented: true,
  recordedAt: "2026-11-01T10:00:00Z",
  recordedBy: "Sala",
};

const ask = (over: Partial<Reservation>) =>
  renderWithApp(
    <CancelReservationDialog
      reservation={{
        id: "r1",
        venueId: "v1",
        date: "2026-11-20",
        serviceDate: "2026-11-20",
        time: "20:30",
        service: "dinner",
        partySize: 4,
        status: "booked",
        version: 1,
        bookedVia: "staff",
        guest: { name: "Ana López" },
        tables: ["t1"],
        ...over,
      }}
      pending={false}
      onConfirm={() => {}}
      onAttended={() => {}}
      onClose={() => {}}
    />,
  );

afterEach(() => {
  resetApiMocks();
  useUiStore.setState({ locale: "en" });
});

describe("cancelling a booking with allergies or diets (ADR-0067)", () => {
  it.each([
    ["en", "booked", "Its allergies and diets are deleted too. If the guest books again, ask again."],
    ["en", "seated", "Its allergies and diets are deleted too. If the guest books again, ask again."],
    ["es", "booked", "También se borran sus alergias y dietas. Si el cliente vuelve a reservar, pregúntaselas otra vez."],
  ] as const)("says in %s that they go, with the booking %s", (locale, status, text) => {
    useUiStore.setState({ locale });
    ask({ status, dietary });
    expect(screen.getByText(text)).toBeVisible();
  });

  it("says nothing of them when the booking has none", () => {
    ask({});
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/allerg/i);
  });
});
