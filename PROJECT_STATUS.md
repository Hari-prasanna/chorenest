# Project status

Checked on 2026-12-11 on branch `dev`. Replace this file after each relevant slice. Requirements are in [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md) and procedures in [README.md](README.md).

## State

The V1 feature set is complete and frozen: only defects and launch work remain. Email password recovery and chat notifications are opt-in and off.

Tests: `npm test` and `npm run test:e2e` (four viewports, mocked backend) passed on the last frontend change. Run both before release. They use fakes for Google services, so they show what the source does, not what Google does.

Local config: `.clasp.dev.json` has a script ID and a deployment ID. `.clasp.prod.json` has a script ID and no deployment ID. Only the DEV credential file exists in `.clasp-auth/`, so `npm run login:status` reports PROD as not set up. Every `deploy:*` refuses a dirty tree, so commit first.

## Verified live (reported by the owner, not rechecked)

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

## Release readiness

Not ready for a PROD launch. Blockers confirmed from the repository:

1. The PROD clasp credentials do not exist (`npm run login:prod`) and no PROD deployment exists.
2. Password recovery stays disabled until the recovery limits above are improved.

Blockers that cannot be checked from the repository: whether the exposed credentials were rotated, and whether recovery mail and Telegram delivery work.

## Next actions

1. Set up the dedicated PROD Google account and project, Sheets, photo folder, secrets, admin account and roster (README, Setup).
2. Authorize MailApp in PROD, set the Telegram group ID and token, configure monitoring and install the Friday trigger.
3. Keep password recovery and chat notifications off until delivery is confirmed and the owner accepts the limits above.
4. Deploy with no maintenance tools, then run the minimal live checks: sign in, one reminder preview, one recovery email to the owner, monitoring health checks.
5. After launch, collect real feedback before adding anything.
