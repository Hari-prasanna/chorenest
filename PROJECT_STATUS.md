# Project status

Checked on 2026-12-15 on branch `dev`. Replace this file after each relevant slice. Requirements are in [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) and procedures in [README.md](README.md).

## State

V1 is complete and, as reported by the owner, deployed and working in PROD. V1.1 is committed on the `dev` branch and on `origin/dev` (checked 2026-12-15). As last recorded, it has not been pushed with clasp to the live DEV project or deployed anywhere; that was not rechecked. V1.2 (House Talk removed, Rent payments, monthly rent status and private rent notifications) is uncommitted in the working copy, labelled `1.2.0` in `Config.js`, and release-checked locally but not pushed or deployed. Email password recovery is opt-in and off.

Tests on the V1.2 release candidate: `npm test` 808 of 808 passed. `npm run test:e2e` (four viewports, mocked backend) ended with 398 passed and 10 failed. One failure was a stale Help topic list in the test, fixed. The other nine were timeouts opening pages while `npm test` ran at the same time. The 10 passed when rerun alone (408 of 408 in total). They use fakes for Google services, so they show what the source does, not what Google does.

Local config: `.clasp.dev.json` has a script ID and a deployment ID. `.clasp.prod.json` has both too, and `.clasp-auth/` has a credential file for each environment. Every `deploy:*` refuses a dirty tree, so commit first.

## Verified live (reported by the owner, not rechecked)

- PROD runs V1 (owner's report, no details checked here).
- Structured execution logs appear in DEV: one record per API call with request ID, operation, outcome, error code, duration and member ID. Tokens, passwords, message text and request bodies are never logged.
- Photo upload worked in DEV on 2026-12-03 after the app created the folder.

## Not verified live

- Password-reset email delivery and the "Send email as you" authorization in the deployed version. A reset request reached the backend and MailApp failed. After the owner saw the consent screen, success was not confirmed.
- Monitoring Sheet writes, the hourly flush and the real health checks.
- Photo viewing and deletion, iPhone keyboard and Home Screen session persistence, CSV download on mobile.
- Telegram delivery. The group ID was once an invitation code. A numeric ID and credential rotation are not confirmed.
- Rotation of credentials exposed earlier in screenshots. Treat the Telegram token and session secret as needing rotation until confirmed. Changing the pepper invalidates every password.
- Real Apps Script behavior of locks, `appendRow` dates and monitoring retention.

## Known issues and limits

- Recovery rate limits per address and per household use the script cache, which can lose counts. The persistent 1-minute gap per account always holds. A reset request for a real account can answer slower than one for an unknown address, because mail latency can exceed the 2.5 s padding. Recovery stays off until the owner accepts this. Admin reset remains available.
- Reset email comes from the deploying Google account, which roommates will see. The consumer daily quota is 100 recipients, and a positive quota check does not prove delivery.
- Hourly monitoring figures are approximate by design, and monitoring runs inside the app, so it cannot report a full outage.
- Reminder duplicates: the week is stored in `REMINDER_STATE`. An `unconfirmed` week is never retried, so check the group first. If the message arrived, leave the state alone. If not, post by hand or delete `REMINDER_STATE` and rerun, not both. A `failed` week is released, so a rerun can send again: do not post by hand and then rerun. `installFridayReminderLogged` leaves exactly one trigger.
- The `MESSAGES` sheet is kept for compatibility but unused since House Talk was removed (V1.2 work, local only). Its old text stays readable in the Sheet.
- At 200% text, the DEV badge in the header overlaps the theme button. The schedule itself fits. Tracked separately, not fixed.

## Open investigation

- Clean League "This month" shows "Couldn’t load the league" live while All time works (reported 2026-12-14, not reproduced). In the local source the real backend answer for a month without points (with or without earlier history) passes the page check and shows "A fresh month, a clean slate", zero rows and no podium; `leaderboard.test.js` now feeds the backend answer through the page code to prove it. The page shows this error only for an `ok: false` answer or one its check refuses. The error card now quotes the request Reference when the server sends one (V1.1, not yet pushed). Next evidence: that Reference, or the execution log record for `getLeaderboard` at the time of the error, and which deployment the live URL serves.

Rent (with a payment) and Feedback fail to display live too (reported 2026-12-15, not reproduced). `test/pageContracts.test.js` feeds the real Rent, Feedback and League answers, built from Sheet Date cells and empty cells, through the page checks: no Date reaches the page and every check passes. Still open: the card wording ("Try again in a moment" or "Check your connection"), the browser console value, the DEV execution log and the deployment version the live URL serves. One untested guess: `app_version` such as `1.2.0` is stored unprefixed and a German-locale Sheet might turn it into a date.

## V1.2 work in local code (R1 House Talk removed, R2 rent backend, R3 Rent tab)

The Chat tab, `listMessages`/`sendMessage`/`deleteMessage`, polling and chat Telegram notifications are removed; Help, the welcome card and the docs no longer mention them. `TextRules.js` now holds the text helpers Feedback uses. The `MESSAGES` sheet, its schema and its rows are untouched, and feedback with page `chat` still lists. The Friday reminder is unchanged. Not yet in live DEV.

R2, rent backend (`RentApi.js`, local only): `submitRentPayment`, `listRentPayments`, `cancelRentPayment` and `adminAcknowledgeRentPayment`, on a new `RENT_PAYMENTS` sheet. Rules are in [Rent payments](docs/BUSINESS_RULES.md#rent-payments). **Migration:** run `setupDatabaseLogged` in each environment before deploying; until then rent calls return the setup message. **Config:** set `RENT_COLLECTOR_MEMBER_CODE` to the collecting admin's member code, or submissions are refused. Automated checks: `rentApi.test.js` and the affected suites against fakes. Nothing has run against Google, and there is no Telegram message for rent yet.

R2.1, rent write fixes (local only): acknowledging and cancelling write the row with one `setValues`; every rent write is flushed before the script lock is released, and a failed write or flush answers `WRITE_FAILED` (the page says the outcome is unconfirmed and a retry is safe); the 60-second duplicate rule includes cancelled payments (new code `RENT_RECENTLY_CANCELLED`, nothing stored); `SheetDb.update` validates the merged `RENT_PAYMENTS` row, keeps status and metadata consistent and treats acknowledged and cancelled rows as final. Covered by `rentApi.test.js` against fakes; `SpreadsheetApp.flush` has not run against Google.

R4A, monthly rent status (local only, backend): `setRentStatus` and `listRentStatuses`, on a new `RENT_STATUS` sheet. A member sets their own status for a month (later arrangement, personal circumstances, paid the landlord directly, rent handled), with an optional pause date or none, which stops reminders for that month. The collecting admin lists every active roommate's status. A month without a row is "update needed". No Telegram reminder reads these statuses yet. **Migration:** `setupDatabaseLogged` adds the sheet in each environment; until then the calls answer with the setup message. Rules are in [Monthly rent status](docs/BUSINESS_RULES.md#monthly-rent-status). Checked with `rentApi.test.js` against fakes, not against Google. `SheetDb.update` now runs one per-sheet check on the merged row (`assertRowUpdate_` in `Schema.js`), which also covers rent payments.

R4B, monthly rent status in the Rent tab (local only, frontend): a status card above the payment form shows the month's status and whether reminders are on, with Update rent status and Resume reminders. A later arrangement or personal circumstances can pause until a date or until month end; the other two stop reminders for the month. The collecting admin gets a third section, Status, listing every active roommate with pause dates and comments, read only; payments stay in the Inbox. Statuses load once the payment list has loaded, then once per month viewed, never on a timer. A pause that has run out reads as reminders on. A save that can't be confirmed keeps the form and reloads the month. Help & Guide has three new entries. Checked with `frontend.test.js` (204 pass) and the Rent Playwright tests against the mocked backend in all four viewports and both themes (52 pass, run with `-g rent`); not against Google, and no full suites yet.

R4C, private rent notifications (local only, backend): `RentNotify.js`. A daily trigger (09:00 to 10:00 Berlin) sends a status reminder on the 10th, 15th, 20th, 25th and 30th to each active roommate whose status for the month has reminders on, once per person and date. A new payment report messages the collecting admin and an acknowledgement messages the payer, after the write is saved and the lock released. Messages go only to private chat IDs from `RENT_TELEGRAM_CHATS`, never the household chat, and stay off until `RENT_NOTIFICATIONS_ENABLED` is `true`. Rules: [Rent notifications](docs/BUSINESS_RULES.md#rent-notifications); setup is in the README. **Setup:** set the two properties, run `previewRentReminderLogged`, then `installRentReminderLogged` in maintenance mode. Checked with `rentNotify.test.js` against a fake Telegram; nothing was sent, no trigger was installed, and no chat ID was verified. The trigger is not covered by the monitoring health check yet.

R3.1: `listRentPayments` no longer stops at 500 payments. The cap was a guess at response size, not a business rule, and it could hide a pending payment and make a month's total too low, because the page adds up totals and the inbox from the full list. The list is complete for the payer, or for the collecting admin across everyone. Covered by a 620-payment test in `rentApi.test.js`; payload size at that scale has not been measured against Google.

R3, Rent tab (local only, frontend): the fourth tab, in `RentView.html` and `App.html`. A month at a time with acknowledged and pending totals of your own payments, a payment form with an optional comment, and the month's history with Cancel on pending payments. The collecting admin also gets an Inbox in the same tab, where Acknowledge asks for a second tap. The list is requested once when the tab is first opened (and again when it is older than five minutes); months switch in the browser and each answer updates the list, so there is no polling. Amounts are parsed and shown in whole cents. Help & Guide has a Rent topic and the welcome card a Rent line. Feedback sent from the Rent tab is filed under the page `rent` (added to `FEEDBACK_PAGES`; existing rows are unaffected). Automated checks: `frontend.test.js` and the Playwright `rent` tests against the mocked backend. Not checked: a real phone, a screen reader, live DEV.

Design pass (local, frontend only, no backend or API change): Rent puts the payment form first and the status card last, and drops the repeated month from its headings; History keeps the four range chips on one row and moves Download CSV below the list; the first row of the History and Monitoring phone lists no longer draws a stray top line; the profile's recent-cleanings rows align their Photo and status badge to the right; admin Feedback drops the Open or Resolved badge the filter already shows; Household keeps yellow for Create account only; the feedback field is "Your message"; the welcome card is shorter. Checked with `frontend.test.js` (204 pass) and targeted Playwright runs at all four viewports (356 pass); screenshots at 390px and 1280px in both themes were reviewed on mock data. No full suites since this pass, no real phone or screen reader.

## V1.1 in local code, not yet in live DEV

Automated checks for everything below: `npm test` (751 tests) and the full Playwright suite (332 runs on four viewports) passed locally against fakes and a mocked backend. None of it has run in a real Google deployment. `APP_VERSION` is `1.1.0`.

- Plans: Swaps and Vacation are now one Plans tab with a switch. Vacation is shown first, and the chosen section is kept while you use other tabs. Loading is unchanged: Vacation refreshes once stale, and Swaps loads on first use and once stale.
- Any signed-in member can choose Send feedback in the profile menu. Reports include the current page and `APP_VERSION`. Admins manage reports under Manage household, then Feedback. See [Feedback rules](docs/BUSINESS_RULES.md#feedback).
- **Migration:** before deploying, run `setupDatabaseLogged` in each environment through maintenance mode (see README). It adds only the `FEEDBACK` sheet and leaves every other sheet unchanged. Until it has run, feedback calls return the setup message.
- My Weekend (Schedule): the signed-in roommate's turn now leads, with "Your turn" in yellow when it is open, or a "Your next turn" card with explicit forecast dates and a note that they can move. Someone else's current turn is a plain card worded by status, and an overdue one comes first. Coming up tags your own turns with "You". Frontend only (`ScheduleView.html`, `Styles.html`); no backend or rule change. The isolated prototype stays in `prototype/my-weekend/` until review. `npm test` (754) and `npm run test:e2e` (388, including 52 new My Weekend checks at 375x667, 375x812, 390x844, 768 and 1280 in both themes) passed locally. Not seen in live DEV yet.
- My Weekend forecast fix: a Coming up turn with a vacation conflict is skipped when it comes up (BUSINESS_RULES, Vacations), so it is no longer shown as your next turn. The card shows your next eligible turn, or "Not in the forecast yet" with the reason and no date. Coming up still lists the conflicted turn with its note. Tests cover a conflict followed by an eligible turn, a conflict with nothing after it, no conflict, and an accepted swap next to a conflict. `npm test` (755) and the My Weekend and schedule Playwright tests (68) passed; the full Playwright suite was not rerun.
- Help & Guide: opens from the profile menu, with eight folded topics. A first-time member sees a welcome card. Dismissing it is remembered in the browser for that environment and member.
- Faster loading:
  - `getRotationSchedule` returns the vacation list, so the page sends one request at startup instead of two.
  - SheetDb opens and checks the spreadsheet once per execution.
  - The hourly monitoring flush writes in batches.
  - In the test fakes, the number of Sheet reads and writes dropped.
  - Real latency has not been measured: after the next DEV push, compare `duration_ms` in the execution logs.
- Polish:
  - Changing primary tabs resets the shared scroll position. The Plans switch keeps keyboard focus and shares the profile button's 44px minimum target.
  - Active controls no longer turn bold.
  - A readable active tab in dark mode.
  - On phones, the Monitoring operations table shows labelled blocks instead of scrolling sideways.
  - The league error now quotes the request Reference.
  - None of this has been checked on a real phone.
- No behaviour change:
  - Vacations cleanup: shared lock wrapper and `vacationSkipNote_`. The stored note format is unchanged.
  - A test keeps the feedback text limit on the page equal to the server's `MESSAGE_MAX_CHARS`.
- Local scripts: `push`, `deploy` and `maintenance:start` share one config check (`readClaspConfigs`). `maintenance:start` now refuses what a push would refuse, before writing anything. Not yet tried with a real `clasp` run.
- The vacation cancellation rule in `docs/BUSINESS_RULES.md` was updated, with approval, to match the code.

## Pending maintainability (not started)

- One browser-API lock helper: `withVacationLock_` (Vacations.js) is the shared "check, lock, session, fixed error" wrapper, but Feedback calls it, and `withPhotoLock_` is a copy. Move it beside `apiError_` under a neutral name and remove the copy. Touches `Feedback.js`, so wait until that work is finished.
- Identical helpers under two names: `isHistoryDate_` = `isDate_`, and `rosterNames_` = `historyNames_`. Keep one of each.

## Next actions

1. Keep password recovery off until delivery is confirmed and the owner accepts the limits above.
2. Confirm the live items under "Not verified live" in PROD: reminder preview, monitoring health checks, Telegram delivery, credential rotation.
3. Collect real feedback before adding V1.1 features.
