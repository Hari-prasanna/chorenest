<p align="center"><img src="docs/brand/logo.png" alt="ChoreNest" width="240"></p>

# ChoreNest

A cleaning-rotation web app for one household. It decides whose weekend it is, handles vacations and swaps, keeps score and records rent reports. It runs on Google Apps Script with Google Sheets as the database, so there is no server to maintain.

## The problem

Shared homes argue about whose turn it is, who is away and who already cleaned. ChoreNest makes the rotation explicit and records what happened, so nobody has to rely on memory or a group chat.

## Features

- **Rotation:** one roommate per weekend. The queue advances when a turn is logged, not by the calendar.
- **Plans:** vacations skip a roommate, and two roommates can swap weekends.
- **Scoring:** points for on-time and late turns, streaks, leaderboards, a history with CSV export and optional cleaning photos.
- **Rent:** members report their own payments and can cancel within 24 hours. The collecting admin sees a read-only household overview. Reports are self-reported, not confirmed payments. Each member also sets a monthly status.
- **Telegram:** roommates connect their own private chat once, from a bot link. A private reminder goes to whoever holds the turn (Friday, then every second day while it is overdue), plus optional private rent messages. Each has a button into the app, and nothing goes to a group chat.
- **Household:** sign-up by personal invitation link or code, account management, feedback, in-app help, monitoring and health checks.

## Architecture

- Backend: Apps Script in `src/backend/`. Only `Endpoints.js` is callable from the browser.
- Frontend: HtmlService with vanilla JS and CSS in `src/frontend/`, no build step.
- Data: Google Sheets, plus a private Drive folder for photos.
- Integrations: Telegram Bot API, and MailApp for optional password recovery.
- DEV and PROD are separate Apps Script projects with separate Sheets and secrets.

## Engineering decisions

- The server takes the acting roommate from the session token. The browser never sends an ID.
- Sensitive writes recheck state under the script lock. Slow work such as hashing, mail and Telegram runs outside it.
- Passwords use PBKDF2 from the bundled `@noble/hashes`.
- Setup and repair tools are owner-only, time-limited and never ship in a deployment.
- Node tests use fakes for Google services, and Playwright runs against a mocked backend. Neither shows how Google behaves, so changes that touch Sheets, Drive, Telegram or mail are also checked on DEV.
- I build this with AI coding agents (Claude Code), following the rules in [AGENTS.md](AGENTS.md).

## Quick start

Needs Node.js 22+.

```
npm ci
npm test
npm run test:e2e
```

Playwright uses your installed Chrome. To run your own copy, follow [docs/SETUP.md](docs/SETUP.md).

## Documentation

- [docs/SETUP.md](docs/SETUP.md): installation, configuration, Telegram, inviting roommates
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): commands, CI, maintenance mode, migration, deployment, rollback
- [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md): rules and permissions
- [docs/DESIGN.md](docs/DESIGN.md): design conventions
- [PROJECT_STATUS.md](PROJECT_STATUS.md): release state, live checks and open items
