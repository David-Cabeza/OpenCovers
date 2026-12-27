import { t } from "@/i18n";
import type { Reservation } from "@/lib/api";

export function guestInitials(name?: string): string {
  if (!name) return "?";
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
}

/** One line that tells a booking from the others in a question about it: its time, its size and its name. */
export function whoBooked({ time, partySize, guest }: Reservation): string {
  const party = t("reservation.who.party", { count: partySize });
  return guest.name ? t("reservation.who.named", { time, party, name: guest.name }) : t("reservation.who.unnamed", { time, party });
}
