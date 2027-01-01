- **Allergies and diets change only on the booking that the person saw.** In the staff app, if a booking
  has changed in anything since it was opened, recording or deleting its allergies and diets is refused
  and the app says so, with what was entered. That window cannot change them any more: close it, open the
  booking again and repeat. The other fields can still be saved, and the window then stays open and shows
  what was not saved and what is recorded now. The HTTP API is the same: `version` was already optional,
  and an integration that sends none is not refused. In a window whose booking somebody else cancels or
  marks as a no-show, the allergies can still be deleted: it asks, names the ones recorded at that moment,
  and deletes nothing if they change again. If something else was entered, the window stays open and says
  that it was not saved.
- **“Delete allergies and diets” in the agenda names what it deletes.** For a cancelled booking it also
  says who recorded it and when. If the booking has changed, nothing is deleted and it says so. With no
  network it fails at once and is not sent later by itself.
- **Edit reservation no longer says “Reservation updated” when a repeated save finds that the allergies are
  not the ones it saved.** If a save whose answer was lost is repeated and somebody else has changed them
  since, it says that the booking changed afterwards. Recorded allergies can be changed or deleted there
  also when the settings of the venue could not be read.
- **In Edit reservation, a touch outside the window no longer closes it while something you entered is not
  saved.** To throw it away, press Cancel. Only that window does this.
- **Still to fix: on a tablet, a message about allergies can cover Save** until you close it with its cross. It
  stays at the bottom when there is no window to say it in: you closed the window before the answer came; you
  deleted the allergies from the menu of the agenda and the booking had changed; or the connection was cut, you
  repeated the save, and somebody else had changed the booking since.
- **Still to fix: on a phone, an open window moves when a message comes or goes.** A tap on Save at that moment
  can save nothing: press it again. In a booking with no allergies recorded, a tap meant for the right end of “Add
  allergies or diets” just as a message goes can land on the cross of the window. That closes it and loses what you
  entered. It was seen on a 390x844 screen, in an area 24 px wide and up to 17 px high. It is not new: 0.3.4 moves
  the window in the same way.
