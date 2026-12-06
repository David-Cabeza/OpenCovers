import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCheckIcon, ClockAlertIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { api, type Reservation } from "@/lib/api";
import { minutesOf } from "@/lib/date";
import { isApiError, errorMessage } from "@/lib/error-message";
import { refreshBookings, rememberReservation } from "@/lib/reservation-cache";

/** The reserved start plus the minutes late, on the clock. `nextDay` when that passes midnight. */
export function expectedArrival(time: string, lateMinutes: number): { time: string; nextDay: boolean } {
  const total = minutesOf(time) + lateMinutes;
  const clock = total % (24 * 60);
  return {
    time: `${String(Math.floor(clock / 60)).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}`,
    nextDay: total >= 24 * 60,
  };
}

/**
 * What a guest's late notice says, and for write and admin staff the way to mark it seen. It says when the guest
 * is expected and nothing about the table: the engine keeps it as it is (ADR-0043).
 */
export function LateNotice({
  venueId,
  reservation,
  canAcknowledge,
  className,
}: {
  venueId: string;
  reservation: Reservation;
  canAcknowledge: boolean;
  className?: string;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");

  const acknowledge = useMutation({
    mutationFn: () => api.acknowledgeLate(venueId, reservation.id, reservation.version),
    onSuccess: (saved) => {
      rememberReservation(queryClient, venueId, saved);
      refreshBookings(queryClient, venueId);
      setMessage(t("agenda.late.marked"));
      // The button is gone once the notice reads as seen, and the focus would fall to the page.
      box.current?.focus();
    },
    onError: (err) => {
      if (isApiError(err, "reservation_changed") || isApiError(err, "invalid_transition")) {
        refreshBookings(queryClient, venueId);
        setMessage(t("agenda.late.changed"));
        return;
      }
      setMessage(errorMessage(err, t("agenda.late.failed")));
    },
  });

  const minutes = reservation.lateMinutes;
  if (reservation.status !== "booked" || !minutes) return null;
  const seen = Boolean(reservation.lateAcknowledgedAt);
  const Icon = seen ? CheckCheckIcon : ClockAlertIcon;
  const arrival = expectedArrival(reservation.time, minutes);

  const when = arrival.nextDay ? `${arrival.time} (${t("dates.nextDay")})` : arrival.time;

  return (
    <div
      ref={box}
      tabIndex={-1}
      data-slot="late-notice"
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 text-sm outline-none", className)}
    >
      <span className="inline-flex min-w-0 items-start gap-1.5">
        <Icon className={cn("mt-0.5 size-4 shrink-0", seen ? "text-muted-foreground" : "text-warning")} aria-hidden="true" />
        <span className="min-w-0 break-words">
          <span className="font-medium">{t("agenda.late.arrives", { time: when, minutes })}</span>
          <span className="text-muted-foreground"> · {seen ? t("agenda.late.seen") : t("agenda.late.unseen")}</span>
        </span>
      </span>
      {canAcknowledge && !seen && (
        <Button variant="outline" disabled={acknowledge.isPending} onClick={() => acknowledge.mutate()}>
          {t("agenda.late.markSeen")}
        </Button>
      )}
      <span role="status" aria-live="polite" className="text-xs text-muted-foreground empty:hidden">
        {message}
      </span>
    </div>
  );
}
