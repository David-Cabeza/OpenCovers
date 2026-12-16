# Legal review brief: hosted demo privacy notice and terms (ADR-0022)

Status: the demo opened to the public on 2026-11-21 by the owner's decision, before any legal review. The privacy notice ([`apps/site/public/privacidad.html`](../apps/site/public/privacidad.html), pull request #262) and the site button (#260) are merged, and the Google sign-in app is published. The terms of use ([`apps/site/public/condiciones.html`](../apps/site/public/condiciones.html)) and the notice were drafted without a lawyer, and nobody has reviewed them. No review will be commissioned (owner decision, `ROADMAP.md` C2, amended 2026-12-03). Nothing here is legal advice or approved text. The notice's open points for a reviewer are listed in a comment at the top of the file. The sign-in form says "By continuing you accept the terms of use and the privacy policy" and links both. The demo collects no newsletter leads and has no consent box (ADR-0022, amendment of 2026-11-21). The demo runs at `demo.opencovers.dev`.

## Who and what

The controller is David Cabeza, a sole trader in Madrid (identity and address are in the notice). The privacy mailbox is `privacidad@opencovers.dev`, forwarded to the controller's inbox.

The demo gives each visitor a sandbox restaurant of their own, filled with invented data, so a restaurateur can try the staff app and the guest booking widget. The visitor signs in with an email link or with Google. The owner of a sandbox can also reset it, which deletes the restaurant and everything in it at once and builds a fresh one, keeping the account and session. The sandbox and the account are deleted after 14 days without use: a visit by the owner, or a call with an API key of the sandbox ([ADR-0022](adr/0022-hosted-demo-sandbox.md), amendment of 2026-12-03). The marketing website `opencovers.dev` stores nothing about visitors and is out of scope except for the notice that covers it.

## Data processed

| Data | Why | Kept |
| --- | --- | --- |
| Email address, normalized email (lowercase, Gmail dots and `+tag` removed) | Account, one sandbox per person | Until deletion, 14 days after the last use |
| With Google: Google user id, name, photo URL, verified-email flag (scopes `openid email profile`). The tokens Google returns are not stored (PR #392) | Sign in | Same |
| Pending magic link: address and a hash of the link, never the link | Sign in; the link expires in 5 minutes and works once | Until it expires |
| Session: date, IP address, user agent | Session security; 7 days, renewed on use | Until the session or the account is deleted |
| Whatever the visitor adds to the sandbox: bookings, guests, notes, blocks, API keys; and what anyone types into its guest widget (name, email or phone, comment) | The product working | Until deletion, 14 days after the last use |
| Times of the visitor's latest demo resets (at most 3; one older than 24 hours is dropped at the next reset, or with the sandbox) | Limit on "Reset my demo" (ADR-0022, amendment of 2026-12-05) | With the sandbox |
| Blocklist entries: a keyed hash of the email or phone, not the value | Venue blocklist feature | With the sandbox |
| Abuse limits: counters per IP (IPv6 per /48) and per normalized email | Stop automated sign-ups | In server memory only, lost on restart, longest window one day |

Allergies and diets: from 2026-12-04, by the owner's order, the demo turns on the field of [ADR-0027](adr/0027-allergies-and-dietary-needs.md) (staff app and API, not the guest widget). Sample bookings carry invented values. The terms, the privacy notice and a notice next to the field say it takes invented data only, never a real allergy, and that each person is responsible for what they type. Nothing checks what is typed. A value lives in the sandbox and is deleted with it. The questions of ADR-0027 remain open, and no instance may use the field with real guests.

Server logs: the API logs start-up lines and errors, not requests, IPs or emails. An unexpected error may carry a technical detail that contains an email. The web server writes no access log. Docker keeps up to three files of 10 MB per container. The demo database has no backups.

Emails the demo sends: the sign-in link, and booking notices of the sandbox restaurant. Both go only to the visitor's verified address. A guest who types another address in the sandbox widget gets nothing. No email goes to anyone else.

Cookies and local storage: one session cookie (`__Secure-better-auth.session_token`, 7 days), one short sign-in cookie for Google (5 minutes), and local storage entries for interface state. No analytics or advertising cookies.

## Processors and places

Contabo GmbH (server and database, a data centre in Lauterbourg, France, run by Contabo France SAS). Resend (email sending; the domain sends from the EU region, Ireland, but Resend keeps its account data in the US). Google (sign in, if chosen; fonts for the app). Cloudflare (DNS and the privacy mailbox forwarding; demo traffic does not pass through it). GitHub (hosts the website and the code; receives no demo data).

Transfers outside the EEA were checked on 2026-11-22 from each provider's official pages. Resend, Google, Cloudflare and GitHub process data in the US. Each states it is certified under the EU-US Data Privacy Framework (DPF) and falls back to the Commission's standard contractual clauses (SCCs) if the framework lapses. Resend's data processing agreement is part of its terms, and so is Cloudflare's and GitHub's. The server is in the European Union and Contabo makes no such transfer. The owner concluded Contabo's data processing agreement; the panel shows it active, concluded 2026-12-16. Its appendix 3 lists one subprocessor, Contabo France SAS (Lauterbourg, France), for data centre operation. The server moved from Hetzner (Helsinki) to Contabo on that date. No other agreement was signed beyond each provider's standard terms. The notice says the same in its transfers paragraph.

## Proposed legal bases (to validate)

| Purpose | Proposal |
| --- | --- |
| Account, session and sandbox | Pre-contractual measures at the visitor's request |
| Abuse prevention (limits, session record) | Legitimate interest |

## Questions for the reviewer

1. Are the two proposed bases right, and does each purpose need an interest assessment or other record?
2. Are the safeguards enough for the transfers outside the EEA (Resend, Google, Cloudflare, GitHub): DPF certification with the SCCs as fallback, and each provider's standard data processing terms? Is more needed, for example a transfer impact assessment, given that Resend keeps its account data in the US although mail leaves from Ireland?
3. A visitor can share the sandbox widget link. Another person then types their data, and the visitor sees it. Who is responsible for that data, and does the notice cover it, or must the widget show its own notice?
4. Does the notice meet the information duties (RGPD art. 13, LSSI), including the identity and address shown? Is the Spanish Data Protection Agency the right authority to name? Are the terms of use sound, and is accepting them by continuing enough?
5. Are the notice and the terms, written in Spanish only, enough for visitors who use the English or other interface languages?
6. Are the session record (IP and user agent) and the rare error log that may contain an email a risk that needs a stated retention or a change?

## What changes after the review

If a review happens, the reviewer's text replaces the bases and the transfers paragraph in the notice, and any change to the terms goes into `condiciones.html`. The same review should cover the waitlist wording in [`legal-review-waitlist.md`](legal-review-waitlist.md).
