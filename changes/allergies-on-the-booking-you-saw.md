- **Allergies and diets change only on the booking that the person saw.** In the staff app, if a booking
  has changed in anything since it was opened, recording or deleting its allergies and diets is refused
  and the app says so, with what was entered. That window cannot change them any more: close it, open the
  booking again and repeat. The other fields can still be saved. The HTTP API is the same: `version` was
  already optional, and an integration that sends none is not refused. In a window whose booking somebody
  else cancels or marks as a no-show, the allergies can still be deleted: it asks, names the ones
  recorded at that moment, and deletes nothing if they change again.
- **“Delete allergies and diets” in the agenda names what it deletes.** For a cancelled booking it also
  says who recorded it and when. If the booking has changed, nothing is deleted and it says so. With no
  network it fails at once and is not sent later by itself.
- **Edit reservation no longer says “Reservation updated” when a repeated save finds that the allergies are
  not the ones it saved.** If a save whose answer was lost is repeated and somebody else has changed them
  since, it says that the booking changed afterwards. After a refusal, a touch outside the window does not
  close it. Recorded allergies can be changed or deleted there also when the settings of the venue could
  not be read.
- **A message no longer covers the buttons of a window on a tablet.** While one shows, a window that would reach
  it ends above it, and takes its size back when the message goes.
