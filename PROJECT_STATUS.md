# Project status

Checked on 2026-12-21 on branch `dev`. Replace this file after each relevant slice. Requirements are in [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md), setup in [docs/SETUP.md](docs/SETUP.md) and release procedures in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

## State

App version is 1.2.1 (`APP_VERSION`, a maintenance release on V1.2). V1 runs in PROD (owner's report, not rechecked). The V1.2 work (Plans, Rent, Feedback, Help, private notifications, invitation sign-up) is committed on `dev`. The slice below is uncommitted local code. Whether anything has been pushed with clasp to live DEV or deployed was not rechecked.

Tests: the full `npm test` and the Playwright smoke suite (`npm run test:e2e:smoke`) passed locally on this working copy, against fakes and a mocked backend only. The full browser suite was not rerun. Nothing in this slice has run against Google or Telegram.

Local config: `.clasp.dev.json` has a script ID and a deployment ID. `.clasp.prod.json` has both too, and `.clasp-auth/` has a credential file for each environment. Every `deploy:*` refuses a dirty tree, so commit first.

## Local slice, not yet in live DEV

- Telegram onboarding: roommates connect their own private chat from a bot link (`TelegramLink.js`, `TELEGRAM_PAIRINGS` sheet, `ROOMMATES.telegram_chat_id`). Pressing Start makes the bot send a six-digit code to that chat, and the roommate types it into the app (10 minutes, five tries); only then is the chat saved. Until a chat is verified the page shows only the connection step, plus Help & Guide and Sign out; the server does not refuse other calls for a missing chat. Reconnect is in the profile menu. An admin can link a known private chat ID. Rules: [Telegram](docs/BUSINESS_RULES.md#telegram).
- Sessions: 60 days without activity, six months at most, tracked in `ROOMMATES.last_active_at` (one write a day at most). Signing in records it and, after 60 quiet days, ends every older token. Background checks do not renew it. Tokens issued before keep their own 30-day expiry.
- App icon: `docs/brand/` has `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png` and `favicon.png` (64), all from the one symbol on white. Apps Script exposes a single icon link (`FAVICON_URL`, via `setFaviconUrl`): host `icon-512.png` and set it. No code change was needed; it is not set in either environment yet.
- Welcome card: the dismissal is stored in `ROOMMATES.welcome_sent_at` by the new `dismissWelcome` call and comes back as `viewer.welcome_dismissed`, so it holds on every device. A member who dismissed it in this browser before is moved to the server once. No schema change; members who never dismissed it see it one more time. To hide it for existing members, fill `welcome_sent_at` in the Sheet.
- Notifications: the cleaning trigger is daily. Fridays send the Friday reminder; every second day after a deadline sends an overdue reminder until the turn is done (`OVERDUE_REMINDER_STATE`). "Paid in full" stops a member's rent reminders for the month.
- Rent: the tab opens on a month overview (paid count, optional due day from `RENT_DUE_DAY`, names with Paid or Not confirmed) with one "Report my rent" dialog. A payment never settles a month; the member's "Paid in full" status does. Payments and status sit under "Payments and status". Only the collecting admin sees amounts, history and comments.
- Invitations: the admin gets a personal link (`?invite=<code>`) that opens sign-up with the code filled in. The bare code still works.
- Frontend: admin Feedback is a table that becomes stacked rows on phones; the logo has no plate and is theme-aware (Dark adds a light edge).
- **Migration:** run `setupDatabaseLogged` in each environment (adds `TELEGRAM_PAIRINGS` and two `ROOMMATES` columns); until then the new code reports the database as not set up. Run `installFridayReminderLogged` again to replace the weekly trigger. Set `TELEGRAM_BOT_USERNAME` and, if wanted, `RENT_DUE_DAY`. Use one bot per environment, without a webhook. See [docs/SETUP.md](docs/SETUP.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Verified live (reported by the owner, not rechecked)

- PROD runs V1 (owner's report, no details checked here).
- Structured execution logs appear in DEV: one record per API call with request ID, operation, outcome, error code, duration and member ID. Tokens, passwords, message text and request bodies are never logged.
- Photo upload worked in DEV on 2026-12-03 after the app created the folder.
- Rent (with a payment), Feedback and the monthly League (This month) displayed correctly live before this slice. The environment and deployed version were not recorded.

## Not verified live

- Everything in the local slice above, in particular the pairing against a real bot (`getUpdates` without an offset, a bot with no webhook), the daily trigger and the overdue messages.
- Password-reset email delivery and the "Send email as you" authorization in the deployed version. A reset request reached the backend and MailApp failed. After the owner saw the consent screen, success was not confirmed.
- Monitoring Sheet writes, the hourly flush and the real health checks.
- Session after switching to another app and back, and after closing from recent apps (Android and iPhone, browser tab and Home Screen icon), the welcome card staying gone on a second device, photo viewing and deletion, iPhone keyboard, CSV download on mobile.
- Telegram delivery in general. Private chat IDs and credential rotation are not confirmed live. The messages are private HTML with one "Open ChoreNest" button, covered by the Node tests only.
- Rotation of credentials exposed earlier in screenshots. Treat the Telegram token and session secret as needing rotation until confirmed. Changing the pepper invalidates every password.
- Real Apps Script behavior of locks, `appendRow` dates, `SpreadsheetApp.flush` and monitoring retention.
- GitHub Actions CI (`.github/workflows/ci.yml`). Checked locally only. It assumes the runner's preinstalled Chrome works with `channel: 'chrome'`.
- Phone checks: the viewport and keyboard handling were tried in Chromium with a faked `visualViewport`, and the layouts at 320 to 430px wide. Not on a real phone, a screen reader or inside the Apps Script frame. The tab icon is off until `FAVICON_URL` names an https URL you host.

## Known issues and limits

- **Unresolved: repeated sign-in on phones.** Some members are asked to sign in again after leaving the app or closing it from recent apps, in a browser tab and from an iPhone Home Screen shortcut. The session is kept only in the page's `localStorage` (`chorenest-session`), and the server records no refusal in these cases, so the browser appears to start with no stored session. The cause is not found and nothing here is claimed fixed. A shortcut that kept the login before the production release has not been compared against the current code. Next step: an on-device comparison (normal tab against Home Screen shortcut, then an older revision on a throwaway project).
- **Unresolved: Home Screen icon.** `docs/brand/` has icon PNGs, but Apps Script exposes only one icon link, so an iPhone Home Screen shortcut may still show a generic or page-screenshot icon. Not verified on a device.
- Pairing: the link works once and for 15 minutes; a forwarded link only sends its code to the chat that pressed Start, so the roommate in the app cannot finish without it. `getUpdates` returns at most 100 pending updates, so a very busy bot could hide a Start. The connection check is not rate limited beyond the sign-in. The step offers Open Telegram, a copyable `/start` command, Check connection and a new link. A DEV report of no code after pressing Start is not yet explained: the cause is open until the health check and the log counts from a live attempt are read.
- The 60-day inactivity clock is per account, not per device: activity on one device keeps the others signed in.
- Recovery rate limits per address and per household use the script cache, which can lose counts. The persistent 1-minute gap per account always holds. A reset request for a real account can answer slower than one for an unknown address. Recovery stays off until the owner accepts this. Admin reset remains available.
- Reset email comes from the deploying Google account, which roommates will see. The consumer daily quota is 100 recipients, and a positive quota check does not prove delivery.
- Hourly monitoring figures are approximate by design, and monitoring runs inside the app, so it cannot report a full outage.
- Reminder duplicates: each reminder is claimed before sending (`REMINDER_STATE` per week and turn, `OVERDUE_REMINDER_STATE` per day and turn; a turn is its due day and rotation owner, so a swap does not send a second message). The send checks the turn and recipient again and releases the claim if they changed; a swap saved in the milliseconds between that check and the Telegram request can still reach the previous holder once. An `unconfirmed` claim is never retried, so ask the person whose turn it is. If the message arrived, leave the state alone. If not, message them by hand or delete that property and rerun, not both. A `failed` claim (including a person without a private chat) is released, so a rerun can send again. `installFridayReminderLogged` leaves exactly one trigger.
- Rent: if a save is reported failed but was stored, the retry finds it and sends no Telegram notice, because only the call that stores a payment notifies.
- The `MESSAGES` sheet is kept for compatibility but unused since House Talk was removed.
- At 200% text, the DEV badge in the header overlaps the theme button. The schedule itself fits. Tracked separately, not fixed.

## Pending maintainability (not started)

- One browser-API lock helper: `withVacationLock_` (Vacations.js) is the shared "check, lock, session, fixed error" wrapper, but Feedback calls it, and `withPhotoLock_` is a copy. Move it beside `apiError_` under a neutral name and remove the copy.
- Identical helpers under two names: `isHistoryDate_` = `isDate_`, and `rosterNames_` = `historyNames_`. Keep one of each.

## Next actions

1. Commit, push to DEV, run the migration above, set the Telegram properties and reinstall the reminder trigger, then check live: pairing with a real bot, an invitation link, the overdue preview, the Rent overview and dialog, and the header and bar with a keyboard open on a real phone.
2. Keep password recovery off until delivery is confirmed and the owner accepts the limits above.
3. Confirm the live items under "Not verified live" in PROD: reminder preview, monitoring health checks, Telegram delivery, credential rotation.
4. Collect real feedback before adding features.
