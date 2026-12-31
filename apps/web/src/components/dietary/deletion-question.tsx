import { dietaryList } from "@/components/dietary/dietary-text";
import { useVenueZone } from "@/hooks/use-venues";
import { useT } from "@/i18n";
import type { Reservation } from "@/lib/api";
import { dateTime } from "@/lib/date";

/** How the server names a program that wrote with a key: by the key, which says nothing to the people who read it. */
const KEY_LABEL = /^key_[0-9a-f]{12}$/;

/** What is asked before the allergies and diets of a booking are deleted: which ones, and for a cancelled one, whose word they are. */
export function DeletionQuestion({ venueId, booking }: { venueId: string; booking: Reservation | null }) {
  const t = useT();
  const zone = useVenueZone(venueId);
  const dietary = booking?.dietary;

  function recorded({ recordedBy: name, recordedAt }: NonNullable<typeof dietary>) {
    const when = dateTime(recordedAt, { timeZone: zone(), dateStyle: "long", timeStyle: "short", hourCycle: "h23" });
    if (!name) return t("dietary.recordedAt", { when });
    return KEY_LABEL.test(name) ? t("dietary.recordedByProgram", { when }) : t("dietary.recordedBy", { name, when });
  }

  return (
    <>
      <p>
        {t("dietary.deleteDescription", {
          time: booking?.time ?? "",
          name: booking?.guest.name || t("agenda.rowGuestless"),
          item: dietary ? dietaryList(t, dietary) : "",
        })}
      </p>
      {dietary && booking.status === "cancelled" && <p className="mt-2">{recorded(dietary)}</p>}
    </>
  );
}
