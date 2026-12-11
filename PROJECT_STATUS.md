# Project status

Checked on 2026-12-11 against branch `dev`, HEAD `2bcea62`. Replace this file after each relevant slice. Requirements are in [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) and procedures in [README.md](README.md).

## Implemented in the code (V1 feature set)

Rotation, vacations, swaps, completion and overdue resolution; accounts, admin management and 30-day sessions; history with CSV export; profiles, human avatars, light/dark/system themes; leaderboard; optional photos; House Talk; Friday reminder; Telegram chat notifications (opt-in); monitoring (structured logs, monitoring Sheet, admin dashboard, health checks); email password recovery (opt-in); guarded maintenance tools for DEV and PROD from one template; separate clasp credentials for DEV and PROD. V1 is feature-frozen: only defects and launch work remain. A final frontend polish is applied: no Beta badge (the notice and the DEV badge stay), header aligned with the content column, Coming up before Who's Away, shorter hero dates, intro paragraphs removed except those that state a rule, 44 px chat delete targets, and Monitoring with the date and operation filters behind a Filters button. A second visual pass followed a design review: Schedule has a page heading, Coming up is three compact avatar/name/weekend rows (no sideways scrolling) and the hero weekend and due are plain columns; Monitoring leads with Success rate and Errors as cards, shows the other three figures as plain text, uses neutral range, Filters, Refresh and Household/Monitoring controls at 44 px, folds the data-quality notes into one row (all notes still in the page) and puts each event time on its own line; Chat has no frame around the message list and a centred empty state.

## Test evidence

| Check | Result | Covers |
|---|---|---|
| `npm test` | 707 of 707 passed | Working tree on 2026-12-11, including the Schedule, Monitoring and Chat pass |
| Targeted: `maintenance`, `claspAuth`, `isolation`, `onboarding` | 56 of 56 passed | Maintenance tooling, clasp account and deployment guards, DEV/PROD isolation |
| `node --test test/frontend.test.js` | 171 of 171 passed | Frontend after the polish below |
| `npm run test:e2e` | 280 of 280 passed | Full run on 4 viewports (375, 390, 768, 1280) against the mocked backend, after the Schedule, Monitoring and Chat pass; two assertions were rewritten for the new layout (Coming up rows, Monitoring figures) |

Automated tests use fakes for Google services. They show what the source does, not what Google does. Run `npm test` and `npm run test:e2e` once before release, since the maintenance rework replaced a test file and the polish touched shared styles.

## Repository state

- Committed on `dev`: all features above, up to `2bcea62` "fix: forgot password logic".
- Uncommitted: DEV/PROD clasp account separation, the unified maintenance tooling (`scripts/maintenance.js` with the template `scripts/editor-tools.template.js`), `engines` (Node 22 or later) in `package.json`, the documentation set and README edits. Nothing deploys from a dirty tree, so commit before any `deploy:*`.
- Local config: `.clasp.dev.json` has a script ID and a deployment ID. `.clasp.prod.json` has a script ID and no deployment ID. Only the DEV credential file exists in `.clasp-auth/`, so `npm run login:status` reports PROD as not set up.

## Verified live (reported by the owner, not rechecked)

- DEV chat works after the `MESSAGES` sheet was created.
- Structured execution logs appear in DEV.
- Photo upload worked in DEV on 2026-12-03 after the folder was created by the app.

## Not verified live

- Password-reset email delivery and the "Send email as you" authorization in the deployed version. A reset request reached the backend and MailApp failed. After the owner saw the consent screen, success was not confirmed.
- Monitoring Sheet writes, hourly flush and the real health checks.
- Photo viewing and deletion, iPhone keyboard and Home Screen session persistence, CSV download on mobile.
- Telegram delivery. The group ID was once an invitation code. A numeric ID and credential rotation are not confirmed.
- Rotation of credentials that were exposed earlier in screenshots. Treat the Telegram token and session secret as needing rotation until confirmed. Changing the pepper invalidates every password.
- Real Apps Script behaviour of locks, `appendRow` dates and monitoring retention.

## Known issues and limits

- Password-recovery rate limits for the address and household use the script cache, which can lose counts. The persistent 1-minute gap per account always holds. A reset request for a real account can answer slower than one for an unknown address (mail latency can exceed the 2.5 s padding). Recovery stays off for public use until the owner accepts this. Admin reset remains available.
- Reset email comes from the deploying Google account, which roommates will see. The consumer daily quota is 100 recipients. A positive quota check does not prove delivery.
- Hourly monitoring figures are approximate by design, and monitoring runs inside the app, so it cannot report a full outage.
- The Telegram call is synchronous and adds latency to a chat send.
- Chat polling reads every message row each time, so it slows as the Sheet grows. Deferred until it is noticeable.
- Deleted chat text stays in the Sheet.

## Release readiness

Not ready for a PROD launch. Blockers confirmed from the repository:

1. The PROD clasp credentials do not exist (`npm run login:prod`), and no PROD deployment exists.
2. The working tree is dirty, which blocks every deploy.

Password recovery stays disabled for launch until the recovery limits in the known issues are improved.

Blockers that cannot be checked from the repository: whether the exposed credentials were rotated, and whether recovery mail and Telegram delivery work.

## Next actions

1. Commit the pending changes (owner).
2. Set up the dedicated PROD Google account and project, Sheets, photo folder, secrets, admin account and roster by following README, Setup.
3. Authorize MailApp in PROD, set the Telegram group ID and token, configure monitoring and install the Friday trigger.
4. Keep password recovery and chat notifications off until delivery is confirmed and the owner accepts the limits above.
5. Deploy with no maintenance tools, then run the minimal live checks: sign in, one reminder preview, one recovery email to the owner, monitoring health checks.
6. After launch, collect real feedback before adding anything.
