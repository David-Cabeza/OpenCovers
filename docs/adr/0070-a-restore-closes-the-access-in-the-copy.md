# ADR-0070: A restore closes the access in the copy

- Status: Accepted
- Date: 2026-12-28
- Deciders: David Cabeza (owner), 2026-12-28: the team signs up again after a restore. The other rules here are defaults chosen while building it, and the project owner can overrule any of them

## Context

A backup holds the accounts, passwords, sessions, memberships, invitations, API keys, connected agents and webhooks of the moment it was made. A restore puts them back, and with them whatever was taken away since. The operator cannot list what was taken away: the database that knew is the one that was lost.

The most common restore is a broken disk in the middle of a service, so whatever closes the access must also let the restaurant work again within minutes.

## Decision

1. **`scripts/restore.sh -L` closes the access in the copy before the copy takes the place of the live database.** One transaction deletes sessions, passwords and sign-in links, memberships, API keys and the grants of connected agents, revokes the pending invitations, turns off the webhooks, and clears the notice address and the venue's own mail account. If it fails, the live database is not touched.
2. **It says closed only after it has counted.** In the same transaction it counts what is left of each kind of access, and that each venue has one live invitation, the one made there. It also checks that the API reads those tables and not others of the same name. Anything else undoes the change and leaves the live database as it was. It counts again after the commit. When the server stops answering and nobody knows which database is in place, it says so and does not say closed.
3. **What OpenCovers did not put in the database is turned off first and named:** triggers, rules and event triggers, because one could undo the closing or open it again later. Functions, schemas, settings kept in PostgreSQL and PostgreSQL users are only named. The script then ends as an error, so nothing starts the service before somebody has read the list.
4. **It does not make a copy safe that somebody else could write in.** Such a copy can run code while it is restored. The guide says to use one from before, and what to do when there is none.
5. **Each venue gets one new admin invitation**, valid once and for 72 hours. The script prints it on the server, so whoever controls the server decides who comes back first. It also prints who was in the team and what has to be set again, and never a key.
6. **The accounts stay, with no way in and their email set aside.** The logs point at them, and an instance with an account cannot be claimed by the next person who signs up. The email is free, so the same person signs up again with it, as a new account.
7. **`-C` does the same to a database already in place**, for a copy that came by hand or with a snapshot of the server, and for lost links. It refuses while something is connected, says how many accounts it puts out and waits for a `yes`.
8. **A copy that is only looked at is not touched**, and the script says that it is open.
9. **Guests keep their links, to a booking and to the waitlist, and the booking page its address.** Closing them would leave out every guest with a booking to stop a link that shows one booking.
10. **The closing is SQL inside `restore.sh`**, because the guide tells the operator of an old instance to bring that one file.
11. **`scripts/restore-access.test.mjs` asks the real API for each access**, before and after, and reads every column of the database. A new column fails the test until somebody says whether it opens something.

## Consequences

- The API is stopped before a restore, and started again only when the script has ended well. The commands of the guide do both, and `-L` and `-C` refuse while something is connected to the live database.
- Access taken away before the restore stays taken away, also when the person signs up again: they need an invitation from somebody inside.
- Everybody signs up again after every restore, also when nothing had been taken away. The owner sends one link per person. The limit on new accounts lets 5 people in per hour from one network, so a bigger team needs it raised for a while. The guide says how. The limit itself does not change here.
- What was booked, changed or cancelled between the copy and the restore is missing, as after any restore. The script and the guide say so, and where to look for it.
- In the history of a booking, what the team did before the restore shows no name, as for anybody removed from a team.
- Notices of new bookings stop until the owner sets the address again. The script says so and names the old one.
- The list of the team is the one of the copy. The owner has to read it, because it can hold somebody who left since.
- A guest link that was replaced after the copy works again, for its one booking and until 48 hours after it. A waitlist link works until the end of its night.
- A permission given by hand to another PostgreSQL user is not restored with `-L`, and such a user makes the script end as an error.
- `restore.sh` writes `membership_audit` rows, which only `recordMembershipAudit` did ([ADR-0044](0044-a-venue-numbers-its-own-events.md)). It numbers them with the same counter, with the API stopped.

## Alternatives considered

- **Only a warning in the guide.** Rejected. It depends on somebody reading it during an outage.
- **Keep the accounts and end only the sessions.** Rejected. An old password and a removed member would work again.
- **Keep a list of what was revoked outside the database, and apply it.** Rejected. A list that is missing or late leaves the access open and says nothing.
- **An API that refuses to start on a database that was not closed.** Rejected. It could leave a restaurant with no service.
- **Close the guests' links too.** Rejected. See point 9.
