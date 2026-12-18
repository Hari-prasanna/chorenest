# AGENTS.md

Shared instructions for every coding agent and developer on ChoreNest, a cleaning-rotation app for one household. Read only what the task needs. The code is the source of truth for implementation, [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) for requirements.

## Where things are

| Need | Read |
|---|---|
| Overview, features, architecture, quick start | [README.md](README.md) |
| Installation and configuration | [docs/SETUP.md](docs/SETUP.md) |
| CI, maintenance mode, migration, deployment, rollback | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| Business rules, permissions and edge cases | [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) |
| Design conventions | [docs/DESIGN.md](docs/DESIGN.md) |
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
- Run the full `npm test` and `npm run test:e2e` suites once at the final release checkpoint (locally, or the manual CI run with `full_browser`), or when explicitly requested.
- Reuse passing results for unchanged code. Never rerun successful tests without a reason.
- Run long tests in the background. Avoid repeated status polling.
- Never weaken or skip tests to hide defects.
- Playwright uses a mocked backend. Distinguish automated results from live Google service verification.
- Frontend rules: no decorative emojis and colours only from theme tokens.
- When implementing several approved changes, batch test execution at the agreed checkpoint unless a test is needed at once to diagnose a defect.
- Do not rerun a suite locally when a successful CI run covers it for the same revision. Automatic CI covers the full Node suite and only the Playwright smoke tests (`npm run test:e2e:smoke`); it covers the full browser suite only when run manually with `full_browser`.

## Documentation

- At the start of a new development task, read `PROJECT_STATUS.md`. Read other documents only when the task touches them.
- `AGENTS.md`, `CLAUDE.md` and `docs/BUSINESS_RULES.md` change only with explicit user approval.
- After significant verified progress, update `PROJECT_STATUS.md`: replace outdated content instead of appending, and keep it concise.
- Each document has one job, and each fact lives in one file. Link instead of copying.
  - `README.md`: overview, features, architecture, engineering decisions and quick start, about 400 to 500 words. Update it only when those materially change.
  - `docs/SETUP.md`: installation and configuration, including Script Properties and Telegram.
  - `docs/DEPLOYMENT.md`: commands, CI, maintenance mode, migration, release and rollback.
  - `docs/BUSINESS_RULES.md`: business logic and permissions.
  - `docs/DESIGN.md`: design conventions.
  - `PROJECT_STATUS.md`: what is built, what is verified live, blockers and next steps.
- Change the document that owns the fact when setup, commands, operations or deployment change, and keep security warnings and operational steps when you shorten anything.
- Write plain, specific language, following the humanizer skill. Keep technical accuracy. Do not invent achievements, metrics or live results.
- No session transcripts, dated forecasts, historical test counts, per-feature version labels or extra documentation files.

## Skills

Use only skills relevant to the task, once each. Avoid overlapping reviews and repeated invocation. Follow each skill's approval requirements, and do not run a separate review pass unless requested or justified by the risk of the change.

- `ponytail`: new code, changes and simplification, kept minimal.
- `codebase-maintainer`: maintainability reviews and approved improvements.
- `frontend-designer`: UI design, usability and accessibility. Follow it with `unslop` for visual refinement and unnecessary UI noise.
- `humanizer`: documentation, comments and user-facing copy.
- `security-review`: sign-in, authorization, rent or financial data, and external integrations.
