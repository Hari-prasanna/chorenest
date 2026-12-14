# ChoreNest

A cleaning-rotation web app for one household. It decides whose weekend it is, handles vacations and swaps, scores finished turns and has a house chat. The backend is Google Apps Script with Google Sheets as the database, so there is no server to run. I build it with AI coding agents (Claude Code); the rules they follow are in [AGENTS.md](AGENTS.md).

V1 runs in production. V1.1 is tested locally but not yet pushed to live DEV or released; see [PROJECT_STATUS.md](PROJECT_STATUS.md) for open items.

## Features

- Rotation: one roommate per weekend. The queue advances when a turn is logged, not by the calendar.
- Plans (V1.1): vacations and swaps in one tab. Roommates on vacation are skipped, and two roommates can trade weekends.
- Scoring: 15 points on time, 10 late, streaks, monthly and all-time leaderboards, and a history with CSV export.
- House Talk chat, a Friday Telegram reminder and optional photos in a private Drive folder.
- Feedback (V1.1): members send reports from any page for admins to resolve.
- Help & Guide (V1.1): answers in the profile menu and a welcome card for new members.
- Admin account management, a monitoring dashboard and health checks.

The tabs are Schedule, Plans, History and Chat. The profile menu holds Help & Guide and, for admins, Manage household.

Rules: [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md).

## Stack

- Backend: Apps Script (V8) in `src/backend/`. Only functions in `Endpoints.js` are callable from the browser; every other name ends in `_`.
- Frontend: HtmlService with vanilla JS and CSS in `src/frontend/`, no build step.
- Data: Google Sheets, plus a private Drive folder for photos.
- Integrations: Telegram Bot API, and MailApp for optional password recovery.
- Tooling: clasp, the Node test runner, and Playwright against a mocked backend.

Passwords use PBKDF2 from the bundled `@noble/hashes`.

## Setup

Needs Node.js 22+ and the [Apps Script API](https://script.google.com/home/usersettings) enabled.

1. Run `npm ci` and `npm run login` (personal account, DEV). For PROD, run `npm run login:prod` with a different Google account that owns the PROD project and sends its mail. Credentials go in `.clasp-auth/`; `npm run login:status` shows both accounts.
2. Create separate Apps Script projects and Sheets for DEV and PROD, both in the Europe/Berlin time zone.
3. Copy `.clasp.example.json` to `.clasp.dev.json` and `.clasp.prod.json`. Set each `scriptId`, and `"environment": "PROD"` in the PROD file.
4. Set Script Properties in each project:
   - `ENVIRONMENT` (`DEV` or `PROD`), `SPREADSHEET_ID`, `PHOTO_FOLDER_ID` (returned by `setupPhotoFolderLogged`)
   - `SESSION_SECRET` and `PASSWORD_PEPPER`: generate with `npm run secrets`, different per environment
   - Optional: `MONITOR_SPREADSHEET_ID`, `PASSWORD_RESET_ENABLED`, `CHAT_NOTIFICATIONS_ENABLED`
   - Telegram: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `APP_URL`, `TELEGRAM_DRY_RUN`. DEV defaults to dry run and PROD to sending, so set it explicitly where nothing should send.
   - DEV only: `PASSWORD_RESET_DEV_RECIPIENTS`
5. Start maintenance mode, push, approve the OAuth scopes, then run `setupDatabaseLogged`, `setupPhotoFolderLogged`, and `onboardRoommateLogged` plus `createAccountLogged` per roommate (the first account needs `ACCOUNT_ROLE=ADMIN`). On PROD also run `installFridayReminderLogged`.
6. End maintenance mode, deploy, and save the deployment ID in the clasp config.

For PROD use the `:prod` variants of the commands below.

## Commands

| Command | Purpose |
|---|---|
| `npm test` / `npm run test:e2e` | Node tests / Playwright with a mocked backend |
| `npm run push:dev` / `push:prod` | Update the editor code only |
| `npm run deploy:dev` / `deploy:prod` | Update the deployment |
| `npm run maintenance:<dev\|prod>:start` / `:end` | Add or remove the temporary editor tools |
| `npm run secrets` / `temp-password` | Generate secrets or a temporary password |
| `npm run bundle:noble -- --check` | Verify the password-hashing bundle |

## Maintenance mode

Setup and repair functions live in `scripts/editor-tools.template.js`, which lists each function and its properties. `maintenance:<env>:start` copies the template to `src/backend/EditorTools.js` and makes the manifest owner-only. Push, set `MAINTENANCE_UNTIL` to a timestamp within the next hour, run the functions from the editor, then run `:end` and delete the temporary properties. The scripts allow only a push while it is on, never a deployment, and a PROD push needs the typed `PROD` confirmation and a clean tree.

## Deployment

1. Run the tests, check the change on DEV and back up the target Sheet.
2. If the schema changed, migrate the database through maintenance mode before publishing code that needs it. For V1.1, `setupDatabaseLogged` adds the `FEEDBACK` sheet in each environment.
3. Set `APP_VERSION` in `Config.js` to the release label; feedback reports record it.
4. If the manifest adds an OAuth scope, push, run any editor function as the deploying account and approve it before deploying.
5. Release code must not include `EditorTools.js` and must keep `executeAs: USER_DEPLOYING` and `access: ANYONE_ANONYMOUS`. Household APIs still require sign-in.
6. Commit, then run `deploy:dev` or `deploy:prod`. Both need a clean tree, and PROD needs the typed confirmation.
7. Check the shared URL, sign-in and the affected features.

Rollback: check out the last good release commit and deploy it with the same deployment ID. Check database compatibility first, and never delete headers or records blindly.

Keep credentials, tokens and clasp configs out of Git, and never share the photo folder. Changing `PASSWORD_PEPPER` invalidates every password, and changing `SESSION_SECRET` signs everyone out.
