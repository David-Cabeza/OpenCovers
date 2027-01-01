- **Allergies and diets change only on the booking that the person saw.** In the staff app, if a booking has changed
  in anything since it was opened, recording or deleting its allergies and diets is refused and the app says so, with
  what was entered. That window cannot change them any more: close it, open the booking again and repeat. The other
  fields can still be saved, and the window then stays open and shows what was not saved and, if somebody else had
  changed the allergies, what was recorded at that moment. If a save whose answer was lost is repeated and had been
  saved, the other fields show what the booking has now. The HTTP API is the same: `version` was already optional, and
  an integration that sends none is not refused. In a window whose booking somebody else cancels or marks as a
  no-show, the allergies can still be deleted: it asks, names the ones recorded at that moment, and deletes nothing if
  they change again. If something else was entered and the booking is still cancelled or a no-show, the window stays
  open and says that it was not saved.
- **“Delete allergies and diets” in the agenda names what it deletes.** For a cancelled booking it also
  says who recorded it and when. If the booking has changed, nothing is deleted and it says so. When
  the browser knows that there is no network, it fails at once and is not sent later by itself.
- **Edit reservation no longer says “Reservation updated” when a repeated save finds that the allergies are
  not the ones it saved.** If a save whose answer was lost is repeated and somebody else has changed them
  since, it says that the booking changed afterwards. Recorded allergies can be changed or deleted there
  also when the settings of the venue could not be read.
- **In Edit reservation, a touch outside the window no longer closes it while something you entered is not
  saved.** To throw it away, press Cancel. After a save has been refused because the booking had changed, a touch
  outside does not close it either, even if you take back what you entered. Only that window does this.
- **Still to fix: on a tablet, a message about allergies can cover Save** until you close it with its cross. It stays
  at the bottom when there is no window to say it in: you closed the window before the answer came; you deleted the
  allergies from the menu of the agenda and the booking had changed, or the deletion could not be done, for example
  because the browser knows that there is no network; or the connection was cut, you repeated the save, and somebody
  else had changed the booking since. When the browser knows that there is no network, the allergies are still in the
  booking: delete them again when the network is back. The message stays even after you repeat the change and it is
  saved, and then still says that it could not be done: close it with its cross. A message of a refusal, or of a
  change that was saved only in part, says which booking it is about. “Could not delete the allergies and diets.” does
  not, nor does “Something went wrong on our side. Try again in a moment.”, which shows when the server fails, and if
  the same one comes up for two bookings, one message shows for both. When the answer was lost, they may have been
  deleted although the message says that they could not be. If in doubt about which one was deleted, look at the row
  of the booking in the agenda once the network is back: it shows what is saved. What you delete shows at once. What
  somebody else changes takes about 5 seconds to show, and up to half a minute if the server had stopped answering.
- **Still to fix: if the server does not answer while you delete allergies from the menu of the agenda, no message
  says so.** The question stays with its buttons off. If you close it then, nothing is left on the screen at first,
  and the allergies can still be in the booking or be deleted later. If nothing at all is answering, after about a
  minute the bar at the top says that the server cannot be reached. The same goes for the Wi-Fi on and a router with
  no way out. It already happened before this change.
  **Whether a message says that the deletion failed or no message shows at all, reload and look at the booking
  before taking an allergy as deleted.** Without a network, wait until it is back. If it still shows, look again
  after a few seconds, because a slow server can delete it after the reload.
- **Still to fix: in Edit reservation, pressing Save again after a refusal can write over what somebody else
  entered.** Once the window has said that the booking changed while you had it open, another Save puts your note,
  name, contact, contact permission or rating in place of theirs. Allergies and diets are not written over. “Saved
  now” under the field shows theirs, except when it is again what the window opened with. It already happened before
  this change. To keep theirs, press Cancel and open the booking again.
- **Still to fix, also in 0.3.4: on a phone, an open window moves when a message comes or goes.** If a message
  disappears while a confirmation is open, the buttons slide down, and a tap meant for "Keep reservation" can cancel
  the booking. The same can happen when you delete allergies from the menu of the agenda, or remove a team member or
  a waitlist entry. In 0.3.4 it also happens when you remove a table or a service. Until this is fixed, wait until
  the message is gone, or close it with its cross, before you open the confirmation. At tablet sizes the buttons do
  not move. In Edit reservation, a tap on Save at that moment can save nothing: press it again. In a booking with no
  allergies recorded, a tap meant for the right end of “Add allergies or diets” just as a message goes can land on
  the cross of the window. That closes it and loses what you entered. It was seen on a 390x844 screen, in an area 24
  px wide and up to 17 px high. Whether that tap also closes it in 0.3.4 was not checked.
