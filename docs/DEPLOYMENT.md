# Deployment

Commands, CI, maintenance mode, migration, release and rollback. First-time installation and configuration are in [SETUP.md](SETUP.md). For PROD use the `:prod` variants of the commands.

## Commands

| Command | Purpose |
|---|---|
| `npm test` / `npm run test:e2e` | Node tests / the whole Playwright suite with a mocked backend |
| `npm run test:e2e:smoke` | The `@smoke` Playwright tests (ten essential flows) on the 375 px phone and 1280 px desktop projects |
| `npm run push:dev` / `push:prod` | Update the editor code only |
| `npm run deploy:dev` / `deploy:prod` | Update the deployment |
| `npm run maintenance:<dev\|prod>:start` / `:end` | Add or remove the temporary editor tools |
| `npm run secrets` / `temp-password` | Generate secrets or a temporary password |
| `npm run bundle:noble -- --check` | Verify the password-hashing bundle |

## Testing and CI

While you work, run only the tests for the code you changed. Before committing or pushing from `dev`, run these once on your own machine, in this order:

```
npm ci                              # after a change to package.json or the lockfile
npm run bundle:noble -- --check
npm test
npm run test:e2e
```

Playwright uses your installed Google Chrome (`E2E_CHANNEL=msedge` for Edge) against a mocked backend. A pass says nothing about Google Sheets, Drive, Telegram or mail. For a change that touches them, also deploy to DEV and check the feature there.

`.github/workflows/ci.yml` runs on Node 22 for every pull request into `master`: `npm ci`, the bundle check and the full `npm test`, then only the smoke browser tests (`npm run test:e2e:smoke`). For the whole browser suite on all four viewports, open the Actions tab, choose CI, Run workflow and tick `full_browser`; do this before a release. A newer run on the same ref cancels the older one. When Playwright fails, the run keeps `playwright-report` and the failure traces for 7 days. The workflow has a read-only token, no secrets and no deploy step. Deployment stays manual, with the guards in `scripts/clasp-env.js`.

## Maintenance mode

Setup and repair functions live in `scripts/editor-tools.template.js`, which lists each function and its properties. `maintenance:<env>:start` copies the template to `src/backend/EditorTools.js` and makes the manifest owner-only.

1. Run `maintenance:<env>:start` and push.
2. Set `MAINTENANCE_UNTIL` to a timestamp within the next hour.
3. Run the functions from the editor.
4. Run `maintenance:<env>:end` and delete the temporary properties.

While it is on, the scripts allow only a push, never a deployment. A PROD push needs the typed `PROD` confirmation and a clean working tree.

## Release

1. Run the tests, check the change on DEV and back up the target Sheet.
2. If the schema changed, migrate the database through maintenance mode before publishing code that needs it. `setupDatabaseLogged` adds any missing sheets (`FEEDBACK`, `RENT_PAYMENTS`, `RENT_STATUS`, `INVITATIONS`, `TELEGRAM_PAIRINGS`) and any missing columns (`ROOMMATES.telegram_chat_id`, `ROOMMATES.last_active_at`, and on `TELEGRAM_PAIRINGS` also `chat_id`, `code_hash`, `code_expires_at`, `attempts`) and leaves existing data unchanged. Until it has run, the new code reports the database as not set up.
   The cleaning reminder trigger is now daily: after the push, run `installFridayReminderLogged` once per environment to replace the weekly one. The overdue reminders keep their own state in the `OVERDUE_REMINDER_STATE` Script Property.
3. Set `APP_VERSION` in `Config.js` to the release label. Feedback reports record it.
4. If the manifest adds an OAuth scope, push, run any editor function as the deploying account and approve it before deploying.
5. Release code must not include `EditorTools.js` and must keep `executeAs: USER_DEPLOYING` and `access: ANYONE_ANONYMOUS`. Household APIs still require sign-in.
6. Commit, then run `deploy:dev` or `deploy:prod`. Both need a clean tree, and PROD needs the typed confirmation.
7. Check the shared URL, sign-in and the affected features.

## Rollback

Check out the last good release commit and deploy it with the same deployment ID. Check database compatibility first, and never delete headers or records blindly.

## Security

Keep credentials, tokens and clasp configs out of Git, and never share the photo folder.
