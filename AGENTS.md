# AGENTS.md

Shared instructions for every coding agent and developer on ChoreNest, a cleaning-rotation app for one household. Read only what the task needs. The code is the source of truth for implementation, [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) for requirements.

## Where things are

| Need | Read |
|---|---|
| Setup, commands, deployment, maintenance, rollback | [README.md](README.md) |
| Business rules and edge cases | [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) |
| What is built, what is verified live, blockers, next steps | [PROJECT_STATUS.md](PROJECT_STATUS.md) |
| Sheet schema | `src/backend/Schema.js` |
| Public endpoints | `src/backend/Endpoints.js` |

## Stack and layout

Google Apps Script backend in `src/backend/`, an HtmlService frontend in `src/frontend/` (vanilla JS, no build step), Google Sheets as the database, a private Drive folder for photos, Telegram Bot API, MailApp for password recovery. Node tests in `test/`, Playwright against a mocked backend in `e2e/`, deployment scripts in `scripts/` (clasp).

- Top-level functions without a trailing `_` are callable from the browser. `Endpoints.js` holds the only public wrappers, each going through `observe_`. Everything else ends in `_`.
- DEV and PROD are separate Apps Script projects with separate Sheets, folders and secrets. The code must work in both and never assume one.

## Working rules

- One agent, narrow slices. Inspect the relevant files first. Make the smallest confirmed fix; no speculative refactoring, no new dependencies or infrastructure without a stated reason.
- If code and a documented requirement disagree, report it. Do not change either side silently.
- Do not run Git commits or pushes, clasp pushes or deployments, trigger installation, live Sheet edits, email or Telegram sends, credential changes or PROD operations unless the task explicitly allows them. Read-only inspection and local tests are always fine.
- Never print, log or commit secrets, tokens, `.clasp-auth/`, clasp configs, passwords, reset codes, email addresses or message text. Docs name Script Properties, never their values.
- Do not widen OAuth scopes, weaken auth or deployment guards, or edit a test just to make it pass. A new scope needs the deploying account to approve it before a deploy.
- Keep user edits that are not part of the task. Check `git status` before editing.

## Security invariants

- The server decides who is acting from the session token. The browser never sends a roommate ID.
- Sensitive writes recheck state under the script lock. Do slow work (hashing, mail, Telegram, monitoring writes) outside it.
- Errors shown to people use the fixed messages in `ScheduleApi.js` (`PUBLIC_ERROR_MESSAGES`). Every `appError_` code needs one, and a test enforces it.
- Stored text is checked against formula injection; rendered text is escaped.
- Maintenance functions are owner-only, run from the editor, and need `MAINTENANCE_UNTIL` within the next hour. Temporary editor tools never ship in a deployment: `scripts/clasp-env.js` enforces this.

## Testing

- During development, run only targeted tests for the changed code.
- For frontend changes, run relevant frontend and Playwright tests only.
- Run the full `npm test` and `npm run test:e2e` suites once at the final release checkpoint, or when explicitly requested.
- Reuse passing results for unchanged code. Never rerun successful tests without a reason.
- Run long tests in the background. Avoid repeated status polling.
- Never weaken or skip tests to hide defects.
- Playwright uses a mocked backend. Distinguish automated results from live Google service verification.
- Frontend rules: no decorative emojis and colours only from theme tokens.

## Documentation

- At the start of a new development task, read `PROJECT_STATUS.md`. Read other documents only when the task touches them.
- `AGENTS.md`, `CLAUDE.md` and `docs/BUSINESS_RULES.md` change only with explicit user approval.
- After significant verified progress, update `PROJECT_STATUS.md`: replace outdated content instead of appending, and keep it concise.
- Update `README.md` only when setup, commands, operations or deployment change.
- Each fact lives in one file. Link instead of copying. No session transcripts or dated forecasts in the docs.
