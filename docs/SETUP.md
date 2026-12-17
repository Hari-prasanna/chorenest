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
| `FAVICON_URL` | Optional https URL of `docs/brand/favicon.png`, hosted by you. Apps Script takes no inline icon, so there is no tab icon until it is set |
| `RENT_COLLECTOR_MEMBER_CODE` | Member code of the one admin who sees the household's rent reports and gets the report messages. Optional: members can report payments without it |

Changing `PASSWORD_PEPPER` invalidates every password, and changing `SESSION_SECRET` signs everyone out.

## Telegram

The cleaning reminder and the rent messages are private. Each goes to one person's chat with the bot, with an "Open ChoreNest" button. Nothing is sent to a group, and a person without a chat is not messaged.

| Property | Purpose |
|---|---|
| `TELEGRAM_BOT_TOKEN` | The bot you create with @BotFather |
| `APP_URL` | This environment's web app URL, the target of the button |
| `TELEGRAM_DRY_RUN` | DEV defaults to a dry run and PROD to sending. Set it explicitly wherever nothing should send |
| `RENT_TELEGRAM_CHATS` | JSON object of member code to private chat ID, for example `{"ALX-001":"123456789"}` |
| `RENT_NOTIFICATIONS_ENABLED` | `true` turns on the rent messages. The cleaning reminder does not use it |

To add a person: they open a one-to-one chat with the bot and send it a message. You read their numeric chat ID yourself and check it before entering it. Only positive IDs are accepted. Groups, channels and an ID used twice are ignored. The old `TELEGRAM_CHAT_ID` is no longer read and can be deleted.

Run the previews first. They send nothing:

- `previewFridayReminderLogged` shows the text, the button and whether the recipient has a chat.
- `previewRentReminderLogged` shows counts only.

Then run `installFridayReminderLogged` and `installRentReminderLogged`. Each leaves exactly one trigger, and `removeRentReminderLogged` takes the rent trigger out again.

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
2. In Manage household, choose Invite to sign up and hand over the code. It is shown once, works once and expires after 72 hours. A new invitation replaces the old one. Nothing is emailed or sent.
3. The roommate chooses "Have an invitation? Create your account" on the sign-in page and enters the code, the roster email, a username and a password. They become a `ROOMMATE`; an invitation never creates an admin.

The code is stored only as a keyed hash. Five wrong emails use a code up, and registration attempts are limited to 20 an hour for the whole household. Rules: [Accounts and access](BUSINESS_RULES.md#accounts-and-access).
