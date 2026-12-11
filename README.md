# ChoreNest

A shared household app for cleaning rotation, vacations, swaps, cleaning history and group chat. Built with Google Apps Script, vanilla JavaScript, Google Sheets, Google Drive and Telegram.

## Setup

Requires Node.js 22 or later (`engines` in `package.json`) and the [Apps Script API](https://script.google.com/home/usersettings) enabled.

1. Run `npm ci`, then `npm run login` to sign DEV in with your personal Google account. For PROD, run `npm run login:prod` with a separate, dedicated Google account that will own the PROD project and send its email. The two accounts must differ. Each environment keeps its own credential file in `.clasp-auth/`. Every push or deploy prints the account it uses, and PROD shows it again at the typed confirmation. `npm run login:status` shows both accounts.
2. Create separate Apps Script projects and Sheets for DEV and PROD. Set their time zones to Europe/Berlin.
3. Copy `.clasp.example.json` to `.clasp.dev.json` and `.clasp.prod.json`. Set the respective `scriptId` and set `"environment": "PROD"` in the PROD config.
4. Configure Script Properties:

| Property | Value |
|---|---|
| `ENVIRONMENT` | `DEV` or `PROD` |
| `SPREADSHEET_ID` | Corresponding Sheet ID |
| `SESSION_SECRET`, `PASSWORD_PEPPER` | Generate separately for each environment with `npm run secrets` |
| `PHOTO_FOLDER_ID` | ID returned by `setupPhotoFolder` |
| `MONITOR_SPREADSHEET_ID` | Optional: separate empty Sheet for monitoring (see Logs and monitoring) |
| `PASSWORD_RESET_ENABLED` | Optional: `true` enables email password recovery (see Operations) |
| `PASSWORD_RESET_DEV_RECIPIENTS` | DEV only: comma-separated addresses that may receive reset emails; DEV emails nobody else |

5. Push owner-only maintenance source (see Operations), authorize the requested Google scopes, and run `setupDatabase` and `setupPhotoFolder`. Run `diagnoseDatabase` on DEV.
6. Add the first roommate and create an ADMIN account using the maintenance tools.
7. Follow Deployment to publish the shared app. Save the deployment ID in the corresponding clasp config.

Fresh PROD: as the PROD account, sign in to script.google.com and enable the Apps Script API. Under that account only, create a standalone Apps Script project, an empty household Sheet, an empty monitoring Sheet and, after `setupPhotoFolder`, the photo folder. Follow the steps above with `ENVIRONMENT=PROD` and `npm run maintenance:prod:start`, then `push:prod`. In the editor run `setupDatabaseLogged` and `setupPhotoFolderLogged`, then `onboardRoommateLogged` and `createAccountLogged` for each roommate, then `installFridayReminderLogged`. Finish with `npm run maintenance:prod:end` and `npm run deploy:prod`.

## Commands

| Command | Purpose |
|---|---|
| `npm test` | Node tests |
| `npm run test:e2e` | Playwright tests with mocked backend |
| `npm run login` / `login:prod` / `login:status` | Sign in to DEV or PROD; show both accounts |
| `npm run push:dev` | Update DEV editor code |
| `npm run deploy:dev` | Update DEV deployment |
| `npm run push:prod` | Update PROD editor code only |
| `npm run deploy:prod` | Update PROD deployment |
| `npm run maintenance:<dev\|prod>:start` / `:end` | Add / remove the temporary editor tools (see Maintenance) |
| `npm run temp-password` | Generate temporary password |
| `npm run bundle:noble -- --check` | Verify password-hashing bundle |

Source: `src/backend/` and `src/frontend/`. Tools: `scripts/`. Tests: `test/` and `e2e/`.

## Project documents

[docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) holds the household rules, [PROJECT_STATUS.md](PROJECT_STATUS.md) the current status and blockers, and [AGENTS.md](AGENTS.md) the rules for developers and coding agents.

## Operations

Admins manage accounts in **Profile → Manage household**. Temporary passwords expire after 72 hours and must be changed at first sign-in. Session, lockout and password rules are in [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md). Mark former roommates inactive in the Sheet; preserve IDs and historical records.

**Forgot password?** is off until `PASSWORD_RESET_ENABLED=true` (rules and limits: [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md)). Only a keyed code hash is stored (in `PASSWORD_RESETS`); addresses, codes and passwords are never logged. Mail is sent from the deploying account (consumer quota: 100 recipients a day), so recipients see its address. A failed send logs `Reset email not sent: <category>` and records `password_reset_email_failed`.

### Maintenance

Back up the Sheet before changes.

`npm run maintenance:<dev|prod>:start` copies the one template (`scripts/editor-tools.template.js`) to `src/backend/EditorTools.js` and makes the manifest owner-only. `npm run push:<dev|prod>` uploads it and `npm run maintenance:<dev|prod>:end` removes it. While maintenance is on, only a push to that environment is allowed (never a deployment). A PROD push still needs the environment's own login, the typed `PROD` confirmation and a clean committed tree: only the two files written by `start` may differ, exactly as written. The tools stay in the editor code until the next push or deploy of release code, which `deploy:<dev|prod>` does.

Set `MAINTENANCE_UNTIL` to an ISO timestamp within the next hour, then run the required editor function:

| Function | Purpose / required properties |
|---|---|
| `setupDatabaseLogged` | Append missing sheets and columns (incl. `MESSAGES`, `PASSWORD_RESETS`); never edits existing cells |
| `diagnoseDatabaseLogged` | Check data and schema, read-only (DEV only) |
| `setupPhotoFolderLogged` | Create the private folder or clean orphaned photos; save the returned ID as `PHOTO_FOLDER_ID` |
| `onboardRoommateLogged` | `ONBOARD_NAME`, `ONBOARD_EMAIL`; optional `ONBOARD_TELEGRAM`, `ONBOARD_POSITION` |
| `createAccountLogged` | `ACCOUNT_MEMBER_CODE`, `ACCOUNT_USERNAME`, `ACCOUNT_TEMP_PASSWORD`; optional `ACCOUNT_ROLE` (`ADMIN` for first admin) |
| `resetAccountPasswordLogged` | `ACCOUNT_MEMBER_CODE`, `ACCOUNT_TEMP_PASSWORD` |
| `resolveOverdueTurnLogged` | `RESOLVE_DUE_DAY` (Sunday, YYYY-MM-DD), `RESOLVE_REASON` |
| `previewFridayReminderLogged`, `installFridayReminderLogged`, `removeFridayReminderLogged` | Preview (never sends), install exactly one trigger, remove it |
| `mailCheckLogged` | Authorize the mail scope and log the remaining daily quota |

Delete temporary properties after use. Installed triggers run editor code (HEAD), so avoid maintenance during reminder execution.

### Logs and monitoring

Every API call writes one structured record (request ID, operation, outcome, error code, duration, member ID, service timings) to the Apps Script log: **Executions**, or Cloud Logging for a standard Cloud project (30-day default retention). Failed requests also log `API error <code>: request <id>`; successful chat polling is not logged. On a server fault (not a refusal such as a wrong password), the error the user sees shows that request ID as "Reference", so you can match it to the log. Tokens, passwords, message text and request bodies are never logged, and error details are sanitized.

Optional monitoring Sheet: create one empty Sheet per environment, owned by the deploying account, and set `MONITOR_SPREADSHEET_ID`. The first write creates `EVENTS` (exact; faults, sign-ins, lock-outs, password and admin actions, Telegram and reset-email failures; at most 120 rows an hour), `HOURLY` and `ACTIVITY` (approximate counts from the script cache; an hour followed by about 6 quiet hours can be lost) and marks the Sheet for that environment; DEV refuses a PROD Sheet and the household Sheet. Rows older than 30 days are deleted. Monitoring failures never affect the app.

**Profile → Manage household → Monitoring** (admins only, manual refresh) shows requests, success rate, latency, errors, member activity and recent events for 24 hours, 7 days or 30 days, and states data gaps. **Run health checks** makes one read-only call each to Sheets, Drive, Telegram `getMe` and the cache. Neither view shows tokens, secrets, IDs or message text.

### Telegram

Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `APP_URL` (the shared `/exec` URL) and `TELEGRAM_DRY_RUN`. DEV defaults to dry run; PROD defaults to sending. Set `true` explicitly in environments that must not send.

Preview with `previewFridayReminder` and install with `installFridayReminder` during maintenance, or create one weekly time-driven trigger for `runFridayReminder` on HEAD, Friday 09:00 to 10:00 Berlin time. Remove duplicates and disable the legacy reminder. Enable sending only after checking the roster, message and destination. Use `removeFridayReminder` to remove the trigger.

Reminders are deduplicated by week. If delivery is unconfirmed, check Telegram before posting manually. Do not blindly retry.

Optional: `CHAT_NOTIFICATIONS_ENABLED=true` posts each new House Talk message (sender, one-line plain-text preview, app link) to the same chat, honoring `TELEGRAM_DRY_RUN`. It is sent once after the message is saved and never retried. A failure does not affect chat and is recorded as a `chat_notification_failed` or `chat_notification_skipped` event.

## Deployment

1. Run tests and verify changes on DEV. Back up the target Sheet.
2. If a schema change is required, use the maintenance workflow to initialize or migrate the database before publishing compatible release code.
3. If the manifest adds an OAuth scope, push, run any editor function as the deploying account and approve the new permission before deploying, or the shared app cannot run. (Password recovery added `script.send_mail`, "Send email as you".)
4. Ensure release source excludes `EditorTools.js` and uses `executeAs: USER_DEPLOYING`, `access: ANYONE_ANONYMOUS`. Household APIs still require app authentication.
5. Commit and run `npm run deploy:dev` or `npm run deploy:prod`. Both require a clean, committed tree; PROD also requires typed `PROD` confirmation.
6. Verify the shared URL, login and affected features.

Rollback: check out the last good release commit and deploy it using the same deployment ID. Check database compatibility first; never delete headers or records blindly. Restore the working branch afterward.

Keep credentials, tokens and local clasp configs out of Git. Never share photo folders publicly. Changing the password pepper invalidates passwords; changing the session secret revokes sessions. Keep DEV and PROD data and secrets separate.
