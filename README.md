# ChoreNest

A shared household app for cleaning rotation, vacations, swaps, cleaning history and group chat. Built with Google Apps Script, vanilla JavaScript, Google Sheets, Google Drive and Telegram.

## Setup

Requires Node.js 22+ and the [Apps Script API](https://script.google.com/home/usersettings) enabled.

1. Run `npm ci` and `npm run login`. Check the personal account with `npm run login:status`.
2. Create separate Apps Script projects and Sheets for DEV and PROD. Set their time zones to Europe/Berlin.
3. Copy `.clasp.example.json` to `.clasp.dev.json` and `.clasp.prod.json`. Set the respective `scriptId` and set `"environment": "PROD"` in the PROD config.
4. Configure Script Properties:

| Property | Value |
|---|---|
| `ENVIRONMENT` | `DEV` or `PROD` |
| `SPREADSHEET_ID` | Corresponding Sheet ID |
| `SESSION_SECRET`, `PASSWORD_PEPPER` | Generate separately for each environment with `npm run secrets` |
| `PHOTO_FOLDER_ID` | ID returned by `setupPhotoFolder` |
| `MONITOR_SPREADSHEET_ID` | Optional: separate empty Sheet for monitoring (see Logs) |

5. Push owner-only maintenance source (see Operations), authorize the requested Google scopes, and run `setupDatabase` and `setupPhotoFolder`. Run `diagnoseDatabase` on DEV.
6. Add the first roommate and create an ADMIN account using the maintenance tools.
7. Follow Deployment to publish the shared app. Save the deployment ID in the corresponding clasp config.

## Commands

| Command | Purpose |
|---|---|
| `npm test` | Node tests |
| `npm run test:e2e` | Playwright tests with mocked backend |
| `npm run push:dev` | Update DEV editor code |
| `npm run deploy:dev` | Update DEV deployment |
| `npm run push:prod` | Update PROD editor code only |
| `npm run deploy:prod` | Update PROD deployment |
| `npm run temp-password` | Generate temporary password |
| `npm run bundle:noble -- --check` | Verify password-hashing bundle |

Source: `src/backend/` and `src/frontend/`. Tools: `scripts/`. Tests: `test/` and `e2e/`.

## Household rules

- Cleaning follows the rotation order. The deadline is Monday 00:00 Berlin. Overdue turns hold the rotation until closed.
- Vacations skip eligible turns without make-up cleaning. Changes must preserve recorded history.
- Accepted swaps exchange two weekends, not the permanent rotation.
- History defaults to 14 days and supports filters and CSV export. Profiles and leaderboard use existing cleaning logs.
- On-time cleaning earns 15 points; late cleaning earns 10. Skips and admin closures earn zero. Late or admin-closed turns reset streaks; vacation skips do not.
- One optional photo per completed cleaning, stored privately in Drive. Failed uploads do not affect cleaning.
- House Talk supports text, emojis and author-only soft deletion. Limit: 1,000 characters and 10 new messages per minute. Deleted text remains in the Sheet.

## Operations

Admins manage accounts in **Profile → Manage household**. Temporary passwords expire after 72 hours and must be changed at first sign-in. Sessions last 30 days from sign-in; sign-out, reset, password change and deactivation revoke sessions. Five failed logins lock an account for 15 minutes. Mark former roommates inactive in the Sheet; preserve IDs and historical records.

### Maintenance

Back up the Sheet before changes. Restore `EditorTools.js` from Git history on a temporary branch, set manifest access to `MYSELF` and use `push:dev` or `push:prod` (never deploy maintenance source). PROD pushes require a clean commit and typed confirmation.

Set `MAINTENANCE_UNTIL` to an ISO timestamp within the next hour, then run the required editor function:

| Function | Purpose / required properties |
|---|---|
| `setupDatabase` | Create missing sheets and columns, including `MESSAGES` |
| `diagnoseDatabase` | Check DEV data and schema (read-only) |
| `setupPhotoFolder` | Create private folder or clean orphaned photos; save returned ID |
| `onboardRoommate` | `ONBOARD_NAME`, `ONBOARD_EMAIL`; optional `ONBOARD_TELEGRAM`, `ONBOARD_POSITION` |
| `createAccount` | `ACCOUNT_MEMBER_CODE`, `ACCOUNT_USERNAME`, `ACCOUNT_TEMP_PASSWORD`; optional `ACCOUNT_ROLE` (`ADMIN` for first admin) |
| `resetAccountPassword` | `ACCOUNT_MEMBER_CODE`, `ACCOUNT_TEMP_PASSWORD` |
| `resolveOverdueTurn` | `RESOLVE_DUE_DAY` (Sunday, YYYY-MM-DD), `RESOLVE_REASON` |

Delete temporary properties after use. Return to the release branch and push its source again. Installed triggers run editor code (HEAD), so avoid maintenance during reminder execution.

### Logs

Every API call writes one structured record (request ID, operation, outcome, error code, duration, member ID, service timings) to the Apps Script log: **Executions**, or Cloud Logging for a standard Cloud project (30-day default retention). Failed requests also log `API error <code>: request <id>`; successful chat polling is not logged. Tokens, passwords, message text and request bodies are never logged, and error details are sanitized.

Optional monitoring Sheet: create one empty Sheet per environment, owned by the deploying account, and set `MONITOR_SPREADSHEET_ID`. The first write creates `EVENTS` (faults, sign-ins, lock-outs, password changes, admin actions, Telegram failures), `HOURLY` (calls, errors, success rate and latency per operation) and `ACTIVITY` (calls per member) and marks the Sheet for that environment; DEV refuses a PROD Sheet and the household Sheet. Rows older than 30 days are deleted. Hourly figures are approximate: they are counted in the script cache, which can lose a count under concurrent calls, is evicted after at most 6 hours, and is written only by the first call of a later hour, so the last hour before a quiet spell of about 6 hours or more can be lost. EVENTS is capped at 120 rows per hour. Monitoring failures never affect the app.

### Telegram

Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `APP_URL` (the shared `/exec` URL) and `TELEGRAM_DRY_RUN`. DEV defaults to dry run; PROD defaults to sending. Set `true` explicitly in environments that must not send.

Preview with `previewFridayReminder` and install with `installFridayReminder` during maintenance, or create one weekly time-driven trigger for `runFridayReminder` on HEAD, Friday 09:00–10:00 Berlin. Remove duplicates and disable the legacy reminder. Enable sending only after checking the roster, message and destination. Use `removeFridayReminder` to remove the trigger.

Reminders are deduplicated by week. If delivery is unconfirmed, check Telegram before posting manually. Do not blindly retry.

## Deployment

1. Run tests and verify changes on DEV. Back up the target Sheet.
2. If a schema change is required, use the maintenance workflow to initialize or migrate the database before publishing compatible release code.
3. Ensure release source excludes `EditorTools.js` and uses `executeAs: USER_DEPLOYING`, `access: ANYONE_ANONYMOUS`. Household APIs still require app authentication.
4. Commit and run `npm run deploy:dev` or `npm run deploy:prod`. Both require a clean, committed tree; PROD also requires typed `PROD` confirmation.
5. Verify the shared URL, login and affected features.

Rollback: check out the last good release commit and deploy it using the same deployment ID. Check database compatibility first; never delete headers or records blindly. Restore the working branch afterward.

Keep credentials, tokens and local clasp configs out of Git. Never share photo folders publicly. Changing the password pepper invalidates passwords; changing the session secret revokes sessions. Keep DEV and PROD data and secrets separate.
