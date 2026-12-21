# Setup

Installation and configuration for one DEV and one PROD environment. Commands, CI and release steps are in [DEPLOYMENT.md](DEPLOYMENT.md). Rules are in [BUSINESS_RULES.md](BUSINESS_RULES.md).

Needs Node.js 22+ and the [Apps Script API](https://script.google.com/home/usersettings) enabled.

## Install

1. Run `npm ci` and `npm run login` (personal account, DEV). For PROD, run `npm run login:prod` with a different Google account that owns the PROD project and sends its mail. Credentials go in `.clasp-auth/`; `npm run login:status` shows both accounts.
2. Create separate Apps Script projects and Sheets for DEV and PROD, both in the Europe/Berlin time zone.
3. Copy `.clasp.example.json` to `.clasp.dev.json` and `.clasp.prod.json`. Set each `scriptId`, and `"environment": "PROD"` in the PROD file.

## Script Properties

Set these in each project. Never put their values in Git, logs or docs.

| Property | Purpose |
|---|---|
| `ENVIRONMENT` | `DEV` or `PROD` |
| `SPREADSHEET_ID` | The household Sheet |
| `PHOTO_FOLDER_ID` | The private photo folder, returned by `setupPhotoFolderLogged` |
| `SESSION_SECRET`, `PASSWORD_PEPPER` | Generate with `npm run secrets`, different per environment |
| `MONITOR_SPREADSHEET_ID` | Optional monitoring Sheet. Without it only the execution log is kept |
| `PASSWORD_RESET_ENABLED` | Optional. Turns on password recovery by email |
| `PASSWORD_RESET_DEV_RECIPIENTS` | DEV only |
| `FAVICON_URL` | Optional https URL of `docs/brand/icon-512.png`, hosted by you (an image link that returns the PNG itself, such as a public repository's raw file link or GitHub Pages). Apps Script takes no inline icon and exposes only this one link, so there is no tab or Home Screen icon until it is set. Browsers scale the one image to the tab, the Home Screen shortcut and the app switcher. `apple-touch-icon.png` (180 px), `icon-192.png` and `favicon.png` (64 px) are the same symbol for hosts that can serve them separately. Set it per environment, then add the Home Screen shortcut again to pick it up |
| `RENT_COLLECTOR_MEMBER_CODE` | Member code of the one admin who sees the household's rent reports and gets the report messages. Optional: members can report payments without it |
| `RENT_DUE_DAY` | Optional day of the month (1 to 28) shown as the rent due date on the Rent tab. Without it no due date is shown |

Changing `PASSWORD_PEPPER` invalidates every password, and changing `SESSION_SECRET` signs everyone out.

## Telegram

The cleaning reminders and the rent messages are private. Each goes to one person's chat with the bot, with an "Open ChoreNest" button. Nothing is sent to a group, and a person without a chat is not messaged.

Use one bot per environment, made with @BotFather. Roommates connect themselves: after signing in they are asked to connect Telegram once, open the bot link and press Start, and the app saves their verified private chat. The app reads the bot's pending updates for this, so the bot must not have a webhook set (a webhook makes the connection step fail with a fixed message), and two environments must not share a bot. If no code arrives, open the admin health checks: the Telegram bot check compares `TELEGRAM_BOT_USERNAME` with the bot that owns the token and reports a webhook, reading only. The Apps Script execution log then shows, per check, how many updates Telegram returned and how many were `/start` commands (counts only). `TELEGRAM_DRY_RUN` never blocks the code: it covers reminders only.

| Property | Purpose |
|---|---|
| `TELEGRAM_BOT_TOKEN` | The bot you create with @BotFather |
| `TELEGRAM_BOT_USERNAME` | The bot's username without the `@`. Together with the token it turns the connection step on. Without it nobody is asked to connect |
| `APP_URL` | This environment's web app URL, the target of the button |
| `TELEGRAM_DRY_RUN` | DEV defaults to a dry run and PROD to sending. Set it explicitly wherever nothing should send |
| `RENT_TELEGRAM_CHATS` | Optional, older setups only: JSON object of member code to private chat ID, for example `{"ALX-001":"123456789"}`. Those people count as connected. A chat saved in the Sheet wins over this list |
| `RENT_NOTIFICATIONS_ENABLED` | `true` turns on the rent messages. The cleaning reminder does not use it |

An admin can also link a private chat ID they already know under Manage household (Link Telegram chat); the app asks Telegram to confirm it is a private chat. Only positive IDs are accepted. Groups, channels and an ID used twice are refused. The old `TELEGRAM_CHAT_ID` is no longer read and can be deleted.

Run the previews first. They send nothing:

- `previewFridayReminderLogged` shows the text, the button and whether the recipient has a chat.
- `previewRentReminderLogged` shows counts only.

Then run `installFridayReminderLogged` and `installRentReminderLogged`. Each leaves exactly one trigger, and `removeRentReminderLogged` takes the rent trigger out again. The cleaning trigger now runs daily (Friday reminder on Fridays, overdue reminder every second day after a deadline), so run `installFridayReminderLogged` again on any environment that still has the old weekly trigger.

## First run

1. Start maintenance mode (see [DEPLOYMENT.md](DEPLOYMENT.md#maintenance-mode)), push and approve the OAuth scopes.
2. Run `setupDatabaseLogged` and `setupPhotoFolderLogged`.
3. Run `onboardRoommateLogged` and `createAccountLogged` for each roommate. The first account needs `ACCOUNT_ROLE=ADMIN`.
4. Set the Telegram properties, run the previews and install the triggers as above.
5. End maintenance mode, deploy, and save the deployment ID in the clasp config.

For PROD use the `:prod` variants of the commands.

## Inviting roommates

There is no open sign-up. An admin either creates an account or invites the roommate to register.

1. Add the roommate with the email address to match (`onboardRoommateLogged`, or Manage household). Registration needs a roster email.
2. In Manage household, choose Invite to sign up and send the personal link (or the bare code). It is shown once, works once and expires after 72 hours. A new invitation replaces the old one. Nothing is emailed or sent. The link needs `APP_URL`; without it only the code is shown.
3. The link opens the sign-up form with the code filled in. With the bare code the roommate chooses "Have an invitation? Create your account" on the sign-in page. They enter the roster email, a username and a password. They become a `ROOMMATE`; an invitation never creates an admin.
4. If Telegram is set up, their first screen asks them to connect it.

The code is stored only as a keyed hash. Five wrong emails use a code up, and registration attempts are limited to 20 an hour for the whole household. Rules: [Accounts and access](BUSINESS_RULES.md#accounts-and-access).
