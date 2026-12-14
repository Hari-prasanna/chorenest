# Project status

Checked on 2026-12-14 on branch `dev`. Replace this file after each relevant slice. Requirements are in [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) and procedures in [README.md](README.md).

## State

V1 is complete and, as reported by the owner, deployed and working in PROD. V1.1 exists only in the local working copy on the `dev` branch. It has not been pushed to the live DEV project or deployed anywhere. Email password recovery and chat notifications are opt-in and off.

Tests: `npm test` and `npm run test:e2e` (four viewports, mocked backend) passed on the last frontend change. Run both before release. They use fakes for Google services, so they show what the source does, not what Google does.

Local config: `.clasp.dev.json` has a script ID and a deployment ID. `.clasp.prod.json` has both too, and `.clasp-auth/` has a credential file for each environment. Every `deploy:*` refuses a dirty tree, so commit first.

## Verified live (reported by the owner, not rechecked)

- PROD runs V1 (owner's report, no details checked here).
- DEV chat works after the `MESSAGES` sheet was created.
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
- The Telegram call is synchronous and adds latency to a chat send.
- Reminder duplicates: the week is stored in `REMINDER_STATE`. An `unconfirmed` week is never retried, so check the group first. If the message arrived, leave the state alone. If not, post by hand or delete `REMINDER_STATE` and rerun, not both. A `failed` week is released, so a rerun can send again: do not post by hand and then rerun. `installFridayReminderLogged` leaves exactly one trigger.
- Chat polling reads every message row each time, so it slows as the Sheet grows. Deferred until it is noticeable.
- Deleted chat text stays in the Sheet.
- At 200% text, the DEV badge in the header overlaps the theme button. The schedule itself fits. Tracked separately, not fixed.

## Open investigation

- Clean League "This month" shows "Couldn’t load the league" live while All time works (reported 2026-12-14, not reproduced). In the local source the real backend answer for a month without points (with or without earlier history) passes the page check and shows "A fresh month, a clean slate", zero rows and no podium; `leaderboard.test.js` now feeds the backend answer through the page code to prove it. The page shows this error only for an `ok: false` answer or one its check refuses. The error card now quotes the request Reference when the server sends one (V1.1, not yet pushed). Next evidence: that Reference, or the execution log record for `getLeaderboard` at the time of the error, and which deployment the live URL serves.

## V1.1 in local code, not yet in live DEV

Automated checks for everything below: `npm test` (751 tests) and the full Playwright suite (332 runs on four viewports) passed locally against fakes and a mocked backend. None of it has run in a real Google deployment. `APP_VERSION` is `1.1.0`.

- Plans: Swaps and Vacation are now one Plans tab with a switch. Vacation is shown first, and the chosen section is kept while you use other tabs. Loading is unchanged: Vacation refreshes once stale, and Swaps loads on first use and once stale.
- Any signed-in member can choose Send feedback in the profile menu. Chat also has a shortcut in its heading. Reports include the current page and `APP_VERSION`. Admins manage reports under Manage household, then Feedback. See [Feedback rules](docs/BUSINESS_RULES.md#feedback).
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
  - A test keeps the chat and feedback text limits on the page equal to the server's `MESSAGE_MAX_CHARS`.
- Local scripts: `push`, `deploy` and `maintenance:start` share one config check (`readClaspConfigs`). `maintenance:start` now refuses what a push would refuse, before writing anything. Not yet tried with a real `clasp` run.
- The vacation cancellation rule in `docs/BUSINESS_RULES.md` was updated, with approval, to match the code.

## Pending maintainability (not started)

- One browser-API lock helper: `withVacationLock_` (Vacations.js) is the shared "check, lock, session, fixed error" wrapper, but Messages and Feedback call it, `withMessageLock_` only forwards to it, and `withPhotoLock_` is a copy. Move it beside `apiError_` under a neutral name and remove both wrappers. Touches `Feedback.js`, so wait until that work is finished.
- Identical helpers under two names: `isHistoryDate_` = `isDate_`, and `rosterNames_` = `historyNames_`. Keep one of each.

## Next actions

1. Keep password recovery and chat notifications off until delivery is confirmed and the owner accepts the limits above.
2. Confirm the live items under "Not verified live" in PROD: reminder preview, monitoring health checks, Telegram delivery, credential rotation.
3. Collect real feedback before adding V1.1 features.
