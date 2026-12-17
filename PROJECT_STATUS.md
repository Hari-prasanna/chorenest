# Project status

Checked on 2026-12-15 on branch `dev`. Replace this file after each relevant slice. Requirements are in [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md), setup in [docs/SETUP.md](docs/SETUP.md) and release procedures in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## State

V1 runs in PROD (owner's report, not rechecked). The Plans, Rent, Feedback, Help and private-notification work is committed and pushed on `origin/dev`. Whether it has been pushed with clasp to live DEV or deployed anywhere was not rechecked, and `Config.js` is labelled `1.2.0`. The working copy adds uncommitted work: invitation sign-up, the CI workflow, the logo, self-service Rent, private Telegram reminders, the mobile viewport fix and the documentation split. Email password recovery is opt-in and off.

Tests: at the release checkpoint the bundle check, the full `npm test` and the full `npm run test:e2e` ran locally on the working copy. One Node test failed, because a keyboard transition rule sat outside the motion block; it was moved there and only that test and the keyboard Playwright test were rerun. Everything else passed. These checks use fakes for Google services and a mocked backend, so they show what the source does, not what Google does. CI has not run on this revision.

Local config: `.clasp.dev.json` has a script ID and a deployment ID. `.clasp.prod.json` has both too, and `.clasp-auth/` has a credential file for each environment. Every `deploy:*` refuses a dirty tree, so commit first.

## Verified live (reported by the owner, not rechecked)

- PROD runs V1 (owner's report, no details checked here).
- Structured execution logs appear in DEV: one record per API call with request ID, operation, outcome, error code, duration and member ID. Tokens, passwords, message text and request bodies are never logged.
- Photo upload worked in DEV on 2026-12-03 after the app created the folder.
- Rent (with a payment), Feedback and the monthly League (This month) display correctly live. Owner-reported, not rechecked here; the environment and deployed version were not recorded. They had failed to display (reported 2026-12-14 and 2026-12-15), the local source never reproduced it, and the cause is not recorded here. Their regression tests stay: `frontend.test.js`, `pageContracts.test.js`, `leaderboard.test.js`, `feedback.test.js`.

## Not verified live

- Password-reset email delivery and the "Send email as you" authorization in the deployed version. A reset request reached the backend and MailApp failed. After the owner saw the consent screen, success was not confirmed.
- Monitoring Sheet writes, the hourly flush and the real health checks.
- Photo viewing and deletion, iPhone keyboard and Home Screen session persistence, CSV download on mobile.
- Telegram delivery. Private chat IDs and credential rotation are not confirmed live. The cleaning reminder, rent reminder and rent payment notice are now private HTML messages with one "Open ChoreNest" button, covered by the Node tests only; nothing was sent live. The cleaning reminder reaches only someone with a chat in `RENT_TELEGRAM_CHATS`.
- Rotation of credentials exposed earlier in screenshots. Treat the Telegram token and session secret as needing rotation until confirmed. Changing the pepper invalidates every password.
- Real Apps Script behavior of locks, `appendRow` dates and monitoring retention.
- GitHub Actions CI (`.github/workflows/ci.yml`). Written and checked locally (YAML parse, guard test, Playwright flags, full Node suite under UTC); never run on GitHub. It assumes the runner's preinstalled Chrome works with `channel: 'chrome'`.
- Invitation sign-up, the Rent retry identity and the deploy-script Git check (release-blocker fixes below): local code, tested against fakes only.
- The logo (V1.2 local code). Rendered locally in Chrome in both themes at 320, 375 and 1280px, not on a phone or inside the deployed Apps Script frame. The tab icon is off until `FAVICON_URL` names an https URL you host (`docs/brand/favicon.png`); Apps Script's documentation does not confirm that an inline data URI works, so none is used.

## Known issues and limits

- Recovery rate limits per address and per household use the script cache, which can lose counts. The persistent 1-minute gap per account always holds. A reset request for a real account can answer slower than one for an unknown address, because mail latency can exceed the 2.5 s padding. Recovery stays off until the owner accepts this. Admin reset remains available.
- Reset email comes from the deploying Google account, which roommates will see. The consumer daily quota is 100 recipients, and a positive quota check does not prove delivery.
- Hourly monitoring figures are approximate by design, and monitoring runs inside the app, so it cannot report a full outage.
- Reminder duplicates: the week is stored in `REMINDER_STATE`. An `unconfirmed` week is never retried, so ask the person whose turn it is (the reminder is private). If the message arrived, leave the state alone. If not, message them by hand or delete `REMINDER_STATE` and rerun, not both. A `failed` week (including a person without a private chat) is released, so a rerun can send again: do not message by hand and then rerun. The one reminder per week is not re-sent to a later swap partner. `installFridayReminderLogged` leaves exactly one trigger.
- The `MESSAGES` sheet is kept for compatibility but unused since House Talk was removed (V1.2 work, local only). Its old text stays readable in the Sheet.
- At 200% text, the DEV badge in the header overlaps the theme button. The schedule itself fits. Tracked separately, not fixed.

## V1.2 work in local code (R1 House Talk removed, R2 rent backend, R3 Rent tab)

The Chat tab, `listMessages`/`sendMessage`/`deleteMessage`, polling and chat Telegram notifications are removed; Help, the welcome card and the docs no longer mention them. `TextRules.js` now holds the text helpers Feedback uses. The `MESSAGES` sheet, its schema and its rows are untouched, and feedback with page `chat` still lists. The Friday reminder is unchanged. Not yet in live DEV.

R2, rent backend (`RentApi.js`, local only): `submitRentPayment`, `listRentPayments`, and `cancelRentPayment` (acknowledgement since removed, see below), on a new `RENT_PAYMENTS` sheet. Rules are in [Rent payments](docs/BUSINESS_RULES.md#rent-payments). **Migration:** run `setupDatabaseLogged` in each environment before deploying; until then rent calls return the setup message. **Config:** set `RENT_COLLECTOR_MEMBER_CODE` to the collecting admin's member code, or submissions are refused. Automated checks: `rentApi.test.js` and the affected suites against fakes. Nothing has run against Google, and there is no Telegram message for rent yet.

R2.1, rent write fixes (local only): acknowledging and cancelling write the row with one `setValues`; every rent write is flushed before the script lock is released, and a failed write or flush answers `WRITE_FAILED` (the page says the outcome is unconfirmed and a retry is safe); a retry of a cancelled payment is refused (`RENT_RECENTLY_CANCELLED`, nothing stored); `SheetDb.update` validates the merged `RENT_PAYMENTS` row, keeps status and metadata consistent and treats acknowledged and cancelled rows as final. Covered by `rentApi.test.js` against fakes; `SpreadsheetApp.flush` has not run against Google.

R4A, monthly rent status (local only, backend): `setRentStatus` and `listRentStatuses`, on a new `RENT_STATUS` sheet. A member sets their own status for a month (later arrangement, personal circumstances, paid the landlord directly, rent handled), with an optional pause date or none, which stops reminders for that month. The collecting admin lists every active roommate's status. A month without a row is "update needed". No Telegram reminder reads these statuses yet. **Migration:** `setupDatabaseLogged` adds the sheet in each environment; until then the calls answer with the setup message. Rules are in [Monthly rent status](docs/BUSINESS_RULES.md#monthly-rent-status). Checked with `rentApi.test.js` against fakes, not against Google. `SheetDb.update` now runs one per-sheet check on the merged row (`assertRowUpdate_` in `Schema.js`), which also covers rent payments.

R4B, monthly rent status in the Rent tab (local only, frontend): a status card above the payment form shows the month's status and whether reminders are on, with Update rent status and Resume reminders. A later arrangement or personal circumstances can pause until a date or until month end; the other two stop reminders for the month. The collecting admin gets a third section, Status, listing every active roommate with pause dates and comments, read only; payments stay in the Inbox. Statuses load once the payment list has loaded, then once per month viewed, never on a timer. A pause that has run out reads as reminders on. A save that can't be confirmed keeps the form and reloads the month. Help & Guide has three new entries. Checked with `frontend.test.js` and the Rent Playwright tests against the mocked backend in all four viewports and both themes (run with `-g rent`); not against Google, and no full suites yet.

R4C, private rent notifications (local only, backend): `RentNotify.js`. A daily trigger (09:00 to 10:00 Berlin) sends a status reminder on the 10th, 15th, 20th, 25th and 30th to each active roommate whose status for the month has reminders on, once per person and date. A new payment report messages the collecting admin (the acknowledgement message was removed with the approval step), after the write is saved and the lock released. Messages go only to private chat IDs from `RENT_TELEGRAM_CHATS`, never the household chat, and stay off until `RENT_NOTIFICATIONS_ENABLED` is `true`. Rules: [Rent notifications](docs/BUSINESS_RULES.md#rent-notifications); setup is in [docs/SETUP.md](docs/SETUP.md). **Setup:** set the two properties, run `previewRentReminderLogged`, then `installRentReminderLogged` in maintenance mode. Checked with `rentNotify.test.js` against a fake Telegram; nothing was sent, no trigger was installed, and no chat ID was verified. The trigger is not covered by the monitoring health check yet.

R3.1: `listRentPayments` no longer stops at 500 payments. The cap was a guess at response size, not a business rule, and it could hide a pending payment and make a month's total too low, because the page adds up totals and the inbox from the full list. The list is complete for the payer, or for the collecting admin across everyone. Covered by a 620-payment test in `rentApi.test.js`; payload size at that scale has not been measured against Google.

R3, Rent tab (local only, frontend): the fourth tab, in `RentView.html` and `App.html`. A month at a time with one reported total of your own payments (it showed acknowledged and pending totals before the approval step was removed), a payment form with an optional comment, and the month's history with Cancel on pending payments. The collecting admin also gets an Inbox in the same tab, where Acknowledge asks for a second tap. The list is requested once when the tab is first opened (and again when it is older than five minutes); months switch in the browser and each answer updates the list, so there is no polling. Amounts are parsed and shown in whole cents. Help & Guide has a Rent topic and the welcome card a Rent line. Feedback sent from the Rent tab is filed under the page `rent` (added to `FEEDBACK_PAGES`; existing rows are unaffected). Automated checks: `frontend.test.js` and the Playwright `rent` tests against the mocked backend. Not checked: a real phone, a screen reader, live DEV.

Design pass (local, frontend only, no backend or API change): Rent puts the payment form first and the status card last, and drops the repeated month from its headings; History keeps the four range chips on one row and moves Download CSV below the list; the first row of the History and Monitoring phone lists no longer draws a stray top line; the profile's recent-cleanings rows align their Photo and status badge to the right; admin Feedback drops the Open or Resolved badge the filter already shows; Household keeps yellow for Create account only; the feedback field is "Your message"; the welcome card is shorter. Checked with `frontend.test.js` and targeted Playwright runs at all four viewports; screenshots at 390px and 1280px in both themes were reviewed on mock data. No full suites since this pass, no real phone or screen reader.

## Release-blocker fixes (local code)

- Rent submission identity: the page makes one random `submission_id` per payment and reuses it for retries. The server stores the payment under `rp1-` plus a keyed hash of the payer and that key, in the existing `payment_id` column, so a retry, even hours later, returns the stored payment and sends no second notice. The 60-second rule still applies across keys. The page keeps one open key (only the key) in browser storage per environment and member, and reuses it for every send, whatever the draft, until `listRentPayments` (`submission_id`) or a non-duplicate save confirms a payment stored under it. "Not found" keeps the key, so a late in-flight request and the next payment cannot both be stored; the same key with other details is `RENT_SUBMISSION_USED`. **Migration:** none; old payments keep their IDs. Known limit: if a save is reported failed but was stored, the retry finds it and sends no Telegram notice, because only the call that stores a payment notifies.
- Phone viewport (local): the shell already filled the viewport with a fixed header and bar and one scrolling region. New: `viewport-fit=cover` and `interactive-widget=resizes-content` in the viewport tag, left and right safe-area padding, and the shell follows the visual viewport's offset as well as its height while a keyboard is open, so a browser panning to a focused field no longer carries the header off screen. A pinch zoom no longer counts as a keyboard. Only Chromium with a faked `visualViewport` and 320 to 430 wide screens were checked; no real iPhone or Android keyboard, and not inside the Apps Script iframe, where `visualViewport` may not report the keyboard.
- Self-service Rent: the approval step is removed (`adminAcknowledgeRentPayment`, its Monitor entry and the payer's acknowledgement message). New payments are Reported (still stored as `pending`); the payer may cancel within 24 hours, checked under the lock (`RENT_CANCEL_EXPIRED`). Submitting no longer needs a collecting admin. The collector's Inbox is now a read-only Household overview; the Rent tab shows one total per month. Old acknowledged rows stay visible and final; old pending rows show as reported. **Migration:** none, no schema change. A page left open on the old version may call the removed endpoint and gets a generic error until reloaded. Checked locally against the mocked backend only: Playwright on all four viewports, then Rent and every page again at 375 and 1280 wide after the last copy changes; not checked on live DEV.
- `scripts/clasp-env.js` stops every push and deploy, DEV and PROD, when Git cannot name HEAD or report the working tree. The clean-tree rule, PROD confirmation and maintenance guards are unchanged.
- The FEEDBACK fixture uses the prefixed `app_version` the schema requires; unprefixed legacy rows keep their own tests in `feedback.test.js`. `ci.test.js` asserts `PLAYWRIGHT_HTML_OPEN: never` on the Playwright step.
- Invitation sign-up (admin: Manage household, Invite to sign up; roommate: "Have an invitation?" on the sign-in page): the invitation's expiry is rechecked with the current time under the lock, after the password hash. The wrong-email limit (5) is stored in the Sheet; the household limit (20 an hour) uses the script cache and can lose counts. **Migration:** `setupDatabaseLogged` adds the `INVITATIONS` sheet in each environment.
- Monitoring refuses an unmarked spreadsheet that has any content (`MONITOR_NOT_EMPTY`); only an empty one, such as a new Sheet's blank sheet, is claimed.
- On phones up to 760px tall the sign-in logo is smaller, so the registration link is on the first screen at 375x667 and 360x640 (checked in Chrome on the mocked page; not at 320x568).

## V1.1 in local code, not yet in live DEV

Automated checks for everything below passed locally against fakes and a mocked backend. None of it has run in a real Google deployment. `APP_VERSION` is `1.1.0`.

- Plans: Swaps and Vacation are now one Plans tab with a switch. Vacation is shown first, and the chosen section is kept while you use other tabs. Loading is unchanged: Vacation refreshes once stale, and Swaps loads on first use and once stale.
- Any signed-in member can choose Send feedback in the profile menu. Reports include the current page and `APP_VERSION`. Admins manage reports under Manage household, then Feedback. See [Feedback rules](docs/BUSINESS_RULES.md#feedback).
- **Migration:** before deploying, run `setupDatabaseLogged` in each environment through maintenance mode (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)). It adds only the `FEEDBACK` sheet and leaves every other sheet unchanged. Until it has run, feedback calls return the setup message.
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

1. Commit, push to DEV, run `setupDatabaseLogged` (adds `INVITATIONS`), set the Telegram properties (see [docs/SETUP.md](docs/SETUP.md)), then check live: invitation sign-up, a Rent retry, the private reminder preview, the Rent, Feedback and League pages, the logo, and the header and bar with a keyboard open on a real phone.
2. Keep password recovery off until delivery is confirmed and the owner accepts the limits above.
3. Confirm the live items under "Not verified live" in PROD: reminder preview, monitoring health checks, Telegram delivery, credential rotation.
4. Collect real feedback before adding V1.1 features.
