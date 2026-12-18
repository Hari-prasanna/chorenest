<p align="center"><img src="docs/brand/logo.png" alt="ChoreNest" width="240"></p>

# ChoreNest

A household management web app for shared cleaning responsibilities, vacations, swaps and rent reporting. It runs on Google Apps Script with Google Sheets as the database, without a dedicated server to maintain.

ChoreNest is running in production and is currently being tested by members of a shared household.

## The problem

Keeping track of cleaning turns, absences and completed tasks can be difficult in a group chat. ChoreNest gives roommates one place to see the schedule, record their cleaning and track rent.

## Features

- **Rotation:** one roommate per cleaning weekend. The queue advances when a turn is resolved, not simply when the calendar changes.
- **Plans:** vacation skips and swaps between roommates.
- **Scoring:** points, streaks, monthly and all-time leaderboards, cleaning history, CSV export and optional cleaning photos.
- **Rent:** monthly payment reporting and household payment status. Members can cancel their own reports within 24 hours. Only the collecting admin can see household payment amounts and private comments. Payments are self-reported, not independently verified.
- **Telegram:** private Friday cleaning reminders, follow-ups every two days while a turn is overdue, and configurable rent notifications. Roommates connect their own Telegram accounts; notifications never fall back to a group chat.
- **Household:** invitation-based registration, account management, feedback, in-app help, monitoring and health checks.

## Architecture

- **Backend:** Google Apps Script (`src/backend/`). Browser API wrappers are defined in `Endpoints.js`.
- **Frontend:** HtmlService with vanilla JavaScript and CSS (`src/frontend/`), without a build step.
- **Data:** Google Sheets and a private Google Drive folder for cleaning photos.
- **Integrations:** Telegram Bot API and MailApp for optional password recovery.
- **Environments:** separate DEV and PROD Apps Script projects, spreadsheets, secrets and Telegram bots.

## Engineering decisions

- The server derives the acting roommate's identity from an authenticated session and enforces permissions.
- Sensitive writes recheck state under a script lock. Slow operations such as password hashing and external messaging are performed outside it.
- Passwords are hashed using PBKDF2 from the bundled `@noble/hashes` library.
- Maintenance tools are owner-only, time-limited and excluded from deployments.
- GitHub Actions runs Node tests and Playwright smoke tests on pull requests. The full browser suite is available for release verification. Google service integrations require separate live checks.
- Development is AI-assisted, following the project conventions in [AGENTS.md](AGENTS.md).

## Quick start

Requires Node.js 22+ and Chrome for browser tests.

```bash
npm ci
npm test
npm run test:e2e:smoke
```

To set up your own running instance, follow [the setup guide](docs/SETUP.md).

## Documentation

- [Setup](docs/SETUP.md): configuration, Telegram and onboarding
- [Deployment](docs/DEPLOYMENT.md): CI, release procedures, migrations and rollback
- [Business rules](docs/BUSINESS_RULES.md): logic and permissions
- [Data model](docs/DATA_MODEL.md): tables, keys and relationships
- [Data dictionary](docs/DATA_DICTIONARY.md): column definitions, types and examples
- [Design](docs/DESIGN.md): UI conventions
- [Project status](PROJECT_STATUS.md): current release, live verification and open items
