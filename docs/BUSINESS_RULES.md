# ChoreNest business rules

Requirements for one household. Each rule names the code that enforces it and the tests that cover it. If the code disagrees with a rule, report the difference and change neither side without the owner's decision. Setup and status are in [README.md](../README.md) and [PROJECT_STATUS.md](../PROJECT_STATUS.md).

Roster, rotation order and dates come from the household Sheet, never from code.

## Time

- The time zone is Europe/Berlin. A weekend is Saturday and Sunday, and its deadline is Monday 00:00 Berlin, exclusive. Sunday 23:59:59 is on time; Monday 00:00:00 is late.
- Boundaries use Berlin calendar days, so daylight saving changes never shift a deadline by a fixed 24 hours. Code: `Calendar.js`, `Rotation.js`. Tests: `calendar.test.js`, `rotation.test.js`.

## Rotation

- Rotation follows completion, not the calendar. A turn that is not cleaned stays with its assignee, overdue, until someone logs it or the owner resolves it. The queue never advances by itself.
- A turn opens on Monday 00:00 of its week, or when the previous turn was resolved if that is later, and falls on the first weekend after that. Resolving a late turn therefore moves the next turn to the next eligible weekend. Early completion never produces two ordinary turns in one weekend.
- Order is the `position` column of `ROTATION`. Positions must be unique and a roommate may appear once. Inside one pass the first active roommate in position order without a conflicting vacation takes the turn.
- With no cleaning logs, the first turn goes to the lowest position and starts after the earliest `created_at` in `ROTATION`. There is no separate anchor setting.
- Inactive roommates are skipped. Roommate IDs, rotation IDs and historical references stay stable. Reordering can change the next assignee, so resolve outstanding turns first. Never invent logs, delete referenced slots or reset real history to force an order.
- A turn's assignee can differ from its owner only through an accepted swap.
- Coming Up lists the next actual turns, including a member who appears more than once. Forecasts assume future turns are completed on time and no new vacation or swap appears.
- Code: `Rotation.js` (pure engine), `ScheduleApi.js`. Tests: `rotation.test.js`, `scheduleApi.test.js`.

## Completing and resolving a turn

- Only the signed-in current assignee can mark the current turn cleaned. The server re-derives the turn under the script lock; the browser never names who cleaned.
- Outcomes in `CLEANING_LOGS.outcome`: `completed`, `vacation_skipped`, `admin_resolved`. Logs are append-only history and are never rewritten to fit a new rotation.
- The owner closes an overdue turn from the editor with `resolveOverdueTurn` (`RESOLVE_DUE_DAY` is the Sunday, `RESOLVE_REASON` is recorded). It scores nothing.
- Code: `CleaningApi.js`, `TurnAdmin.js`. Tests: `cleaningApi.test.js`, `turnAdmin.test.js`.

## Vacations

- A vacation has a start date (first day away) and a return date (first day back), both Berlin dates, with return after start.
- A turn that falls in a vacation is skipped and logged `vacation_skipped`. There is no make-up turn and no priority on return. The member keeps their normal place in the cycle. A skip does not use up its weekend: the next roommate can still clean it if it lies ahead.
- A vacation added after a turn was assigned does not hand that turn to someone else, but the turn is skipped when it comes up. An overdue turn whose assignee is away is skipped too, so the household is not blocked.
- Limits: at most 120 days, at most 366 days ahead, at most 10 active vacations per roommate, no overlap with the roommate's other vacations.
- You can plan, edit, end or cancel your own vacation. A started vacation keeps its start. Cancelling is a soft delete (`cancelled_at`). It is refused if the vacation already caused a skip, or if it has started and removing it would change the current turn. An upcoming vacation can still be cancelled when that changes who cleans the open turn; the page says who would clean instead before you confirm. An edit is refused if a recorded skip would fall outside the new dates.
- Opening the schedule can write a skip log, so reading the schedule is not always a pure read.
- Code: `Vacations.js`, `VacationSkips.js`. Tests: `vacation.test.js`, `vacationApi.test.js`, `vacationEdit.test.js`.

## Swaps

- A swap temporarily exchanges two specific turns (one weekend each). It never changes `ROTATION` or the permanent order.
- Status: `pending`, then `accepted` or `declined` by the receiver, or `cancelled` by the requester. Pending requests do not expire. Everything is checked again under the lock when the receiver accepts.
- A turn is refused if it is not upcoming for that roommate, its weekend has started, it is already swapped or in another request, or either partner is away or inactive that weekend. The engine must be able to apply the swap.
- Turns up to 26 turns ahead can be swapped; the picker lists up to 16.
- A vacation added later can make an accepted swap impossible. The page shows it as not applied and the normal rotation applies. Past records stay as they were.
- Code: `SwapApi.js`, `Rotation.js` (`applySwaps_`). Tests: `swapApi.test.js`, `rotation.test.js`.

## Scoring and leaderboard

- The roommate who actually cleaned scores, which on a swapped turn is the partner. Points: 15 on time, 10 late, 0 for `vacation_skipped` and `admin_resolved`.
- Streak: on time adds one. Late and admin-resolved reset it to zero. A vacation skip leaves it unchanged.
- Points and streaks are computed from `CLEANING_LOGS` on every request. No points table exists.
- A turn belongs to the month of its weekend's Sunday (Berlin). Periods are `month` (current Berlin month, the default) and `all`. The current streak always counts all time; the best streak is within the chosen period.
- Equal points share a rank (1, 1, 3). The backend ranks everyone; the page shows no rank and no podium place for a score of 0. Active roommates always appear. A former roommate appears only with records in the period.
- On-time percentage is on time divided by completed turns, and absent when none were completed.
- Code: `Leaderboard.js`, `MemberApi.js`. Tests: `leaderboard.test.js`, `memberApi.test.js`.

## History

- The default view is the last 14 days, with 30, 90 and all-time options, filtered by the weekend's Sunday, 25 rows per page.
- CSV export covers the whole selected range, not the visible page.
- Code: `HistoryApi.js`. Tests: `historyApi.test.js`.

## Photos

- Optional, one JPEG per completed cleaning, at most 512,000 bytes after decoding. The browser scales the longest edge to 1280 px before upload.
- Only the cleaner can attach one (once). The cleaner or an admin can delete it. Any signed-in household member can view it.
- A failed upload never undoes the cleaning. Files live in a private Drive folder that the app created (`drive.file` scope). Never share the folder or use public links.
- Code: `Photos.js`, `PhotoView.html`. Tests: `photos.test.js`.

## House Talk (retired)

- The household chat was removed in V1.2. The Chat tab, its endpoints, polling and Telegram notifications are gone.
- The `MESSAGES` sheet and its schema stay for compatibility. Nothing reads or writes it, existing rows are kept, and `setupDatabaseLogged` still checks it.
- Older feedback reports sent from the Chat page keep the page value `chat` and stay readable.
- Code: none. `TextRules.js` keeps the text rules that Feedback uses.

## Feedback

- Any signed-in member can send feedback: a category (Bug, Performance, Suggestion or Other) and plain text of 1 to 1,000 characters. The page name and the app version are attached automatically. Nothing else is collected: no token, password or diagnostics. There are no attachments and no notifications.
- A report starts `open`. Only admins can list reports and mark them `resolved` or reopen them. The author is the signed-in member, never a value from the browser.
- The same member, text, category and page within 60 seconds is stored once. Each member can send 5 reports per 10 minutes.
- Stored text carries the same invisible prefix as other stored text (`TextRules.js`) and is escaped when shown.
- Code: `Feedback.js`, `FeedbackView.html`. Tests: `feedback.test.js`.

## Rent payments

- A member reports a payment themselves: a rent month (YYYY-MM), the amount actually paid in euros and an optional comment. The server stores whole cents (1 to 1,000,000, so at most 10,000.00 EUR per submission). A month may have several partial payments; each is its own record.
- The month must lie within 24 months before and 12 months after the current Berlin month.
- Nobody approves a payment: it counts as reported once it is stored. Status: Reported (stored as `pending`, so older rows read the same), then Cancelled if its payer cancels it. Only the payer can cancel, and only within 24 hours of sending it; the server checks the deadline by its own clock under the lock and refuses later with `RENT_CANCEL_EXPIRED`. Cancelling again changes nothing. A cancelled payment is final, and the storage layer refuses any change to it.
- Acknowledged payments come from the retired approval step. They are kept and shown as Acknowledged, count like reported ones, and cannot be cancelled or changed. Pending payments from before count as reported; most are past their 24 hours. A write is flushed before the lock is released, and a failed write or flush is reported as not confirmed, so the payer can safely retry.
- The collecting admin is the active ADMIN whose member code is the `RENT_COLLECTOR_MEMBER_CODE` Script Property, checked against the Sheet on every call. They see everyone's payments in a read-only Household overview, with a total that leaves out cancelled payments. Another admin gets no extra access. Members can report payments while none is set; nobody is messaged then.
- A payment, its amount and its comment are visible only to its payer and to the collecting admin. Someone else's payment looks like one that does not exist. Everyone sees the month overview below, which carries names and a paid flag and nothing else.
- A payment never settles a month, so partial payments are fine. The month counts as paid only when the member confirms it with the status "Paid in full" (see below), which the report dialog offers as "This completes my rent for the month". Nobody approves it.
- Each submission carries a random key made by the page and reused for its retries. The server stores the payment under an ID derived from the payer and that key, so a retry (a lost answer, a double tap, however late) returns the stored payment instead of adding another, and sends no second Telegram message. The same key with another month, amount or comment is refused with `RENT_SUBMISSION_USED`, and a retry of a payment that has been cancelled since is refused too. A key belongs to its payer: another member sending it gets their own payment. Under different keys, the same payer, month, amount and comment within 60 seconds is still one payment (a reported twin answers as the existing payment, a cancelled one is refused); after that it is a separate partial payment. The page keeps one open key, and nothing else, on the device per environment and member, across reloads and sign-ins. Every send reuses it, whatever the draft, until the server confirms a payment stored under it. "Not found" and refusals do not end it, so a late copy of an unconfirmed request and the payment sent after it can never both be stored. Each member can submit 10 new payments in any ten minutes, and cancelled ones still count.
- Month and comment are stored behind an invisible prefix so Sheets does not read them as a date or a formula; comments follow the Feedback text rules and are escaped when shown.
- Rows are never deleted. Cancelled payments stay in the Sheet.
- Month overview (`getRentOverview`): every active roommate's name and avatar, whether they are "Paid" or "Not confirmed" for the month, and the count of paid roommates. The due day comes from the optional `RENT_DUE_DAY` Script Property (1 to 28); without it no due date is shown. The overview never carries an amount, comment, pause or status other than paid, and it is the same for members, other admins and the collecting admin.
- Code: `RentApi.js`. Tests: `rentApi.test.js`. The Rent tab shows the overview, a "Report my rent" dialog and, under "Payments and status", the member's own payments and status. The collecting admin also has Household and Status pages. Telegram messages are under Rent notifications.

## Monthly rent status

- Each roommate has at most one status per month, and each month starts on its own as "update needed" (reminders on). A month without a record is update needed.
- A member sets only their own status: paid in full, a later payment arrangement, personal circumstances, a direct settlement with the landlord, or rent handled. Each stops reminders for that month, or pauses them until a chosen date. Paid in full, the landlord and rent handled have no pause date. The date must be after today (Berlin) and at most 366 days ahead. Update needed has no pause date. The month follows the same range as rent payments.
- A comment is optional, follows the Feedback text rules and is stored as text.
- Members see only their own status. The collecting admin sees the status of every active roommate. Another admin gets no extra access.
- A status never creates, acknowledges, cancels or changes a payment, and a payment never changes a status.
- Rows are never deleted; setting a month back to update needed rewrites its row. A write that changes nothing writes nothing.
- Code: `RentApi.js`. Tests: `rentApi.test.js`. Reminders read these statuses: see [Rent notifications](#rent-notifications).

## Telegram

- Connecting: Telegram is a standard onboarding step whenever `TELEGRAM_BOT_TOKEN` and `TELEGRAM_BOT_USERNAME` are set. A signed-in roommate without a verified private chat sees only a connection step (install help, "Open Telegram", "Copy /start command", "Check connection", "Get a new link", then a code field) plus Help & Guide and Sign out, until the chat is verified. Without that configuration nobody is held back. The gate is in the page; the server refuses nothing else for a missing chat.
- Pairing: the server makes a 16-character token and shows it only inside the bot link `https://t.me/<bot>?start=<token>`. It stores only a keyed hash that covers the environment, the roommate and the expiry. One row per roommate: a new link replaces the old one. A link lasts 15 minutes and works once. The server reads the bot's pending updates with `getUpdates` without an offset (it confirms nothing, so it cannot starve another consumer) and accepts only `/start <token>` sent in a private chat by the chat's own user, never a bot, group or channel. Pressing Start does not connect anything. The link is used up (stored and flushed under the script lock) and the bot sends a six-digit code to the chat that pressed it, so a forwarded link cannot finish the connection for the signed-in roommate. The roommate types the code in the app. It lasts 10 minutes and allows 5 tries; its keyed hash covers the environment, the roommate and the chat, and only the newest works. A correct code is used up and flushed first, and only then is the chat saved in `ROOMMATES.telegram_chat_id`. If the save fails, or the code is wrong five times, expired or used, the roommate starts again with a new link. A phone number is never asked for, and the bot token is never sent to the browser.
- One chat belongs to one roommate. A chat already used by someone else is refused, when Start is pressed and again when the code is entered. Reconnecting uses the same flow from the profile menu and replaces the chat once the new one is verified. Roommates already listed in `RENT_TELEGRAM_CHATS` count as connected and do not repeat onboarding; the Sheet value wins when both exist.
- An admin can link a private chat ID they already know. The server asks Telegram whether it is a private chat first.
- Environments: DEV and PROD must each have their own bot. A bot shared by both is not supported, because only one environment can read its updates reliably. The bot must have no webhook: a webhook stops `getUpdates`, and the connection step then fails with a fixed message. The admin health check reports a webhook and a `TELEGRAM_BOT_USERNAME` that is not the token's bot.
- Friday reminder: one daily trigger, 09:00 to 10:00 Berlin, shared with the overdue reminder below. The Friday message goes out only on a Berlin Friday between 08:30 and 12:00.
- The reminder is private. It goes only to the roommate who holds the current turn, after swaps, vacation skips and the rotation are applied, so a swap partner is told for the turn they cover and someone on vacation is not. It greets that person by first name, gives the weekend, says "overdue" if the turn is overdue and names no other roommate except whose turn a swap partner is covering. It carries one "Open ChoreNest" button to this environment's `APP_URL`, and the person marks the turn cleaned in the app. It never names an amount or a comment, and nothing is done from Telegram.
- The recipient's chat is their verified chat in the Sheet or, for older setups, their entry in `RENT_TELEGRAM_CHATS`; either must be a positive private chat ID. A person without a chat is not messaged, and there is no fallback to a group or to another person: the run reports `NO_RECIPIENT_CHAT`, counts as `failed` and releases the week. `TELEGRAM_CHAT_ID` is no longer used.
- One delivery per reminder week and turn. A turn is identified by its due day and rotation owner, not by who holds it. The run claims the week (and turn) before sending, then rebuilds the reminder and sends nothing, releasing the claim, if the turn or the recipient has changed since. The Telegram request itself is made outside the script lock, so a swap saved between that check and the request can still reach the previous holder once. If Telegram confirms, the week is `sent`. A certain failure is `failed` and the week is released. An uncertain result is `unconfirmed` and is never retried automatically: ask the person whose turn it is, and message them by hand if nothing arrived. The week's one reminder is not sent again to someone who takes the turn by a later swap.
- Overdue reminder: the same private message and button, for the roommate who holds a turn that is overdue, on days 2, 4, 6 and so on after the turn's deadline (Sunday 23:59:59), until it is completed. It uses the rotation, swaps and due date as they are, so a swap partner is told for the turn they cover and someone on vacation is not. A day that is a Friday sends only the Friday reminder. It never sends twice for the same Berlin day and turn, whoever holds it, and one that may have arrived is not retried. It has its own claim record, so it never blocks or repeats the Friday one.
- A dry run (the DEV default, see `TELEGRAM_DRY_RUN`) builds the message and sends nothing, claims nothing and writes nothing, not even a vacation skip: it plans skips in memory only. It covers reminders and rent messages only; the pairing code is always sent, because the roommate asked for it.
- Code: `Reminder.js`, `Telegram.js`, `TelegramLink.js`. Tests: `reminder.test.js`, `telegram.test.js`, `telegramLink.test.js`.

## Rent notifications

- Off by default. They send only when `RENT_NOTIFICATIONS_ENABLED` is `true`, and follow the same dry-run setting as the Friday reminder (DEV does not send unless `TELEGRAM_DRY_RUN` is `false`).
- Every rent message goes to one person's private chat: their verified chat in the Sheet, or for older setups their entry in `RENT_TELEGRAM_CHATS`, which is checked by hand. Only a positive chat ID counts. The household chat, a negative ID, a channel name and an ID listed for two people are ignored, and there is no fallback to the group. A person without a chat is not messaged.
- Monthly reminder: one daily trigger, 09:00 to 10:00 Berlin. The run acts only between 08:30 and 12:00 Berlin, and only on the 10th, 15th, 20th, 25th and 30th of a month that has that day (there is no 30 February). A missed day is not made up.
- Who gets it: each active roommate with a chat whose status for the current month has reminders on. That means update needed, no record, or a pause whose date has come. A pause date is the first day reminders are back. A status without a pause date stays off for the whole month, and the next month starts on again.
- The reminder asks for a status update. It never says whether rent is paid. Reported or acknowledged payments are not read, because they do not show that the full rent is covered; only a status turns reminders off. "Paid in full" is such a status, so a member who confirmed the month stops getting reminders for it.
- One reminder per person and reminder date. A send that certainly failed can be tried again by running the job again that day. One that may have arrived is not retried.
- Payment messages: the collecting admin is told when a new payment is reported. A duplicate, a retry or a cancellation sends nothing, nor does the collecting admin's own report. The message names the payer and the month, never an amount or a comment.
- A Telegram problem never changes a payment or a status, and the answer to the person who acted is the same. Logs hold fixed codes and counts, never a token, chat ID, name, amount or comment.
- Code: `RentNotify.js`. Tests: `rentNotify.test.js`.

## Accounts and access

- No open sign-up: a roommate gets an account only by an admin's invitation (below) or an admin creating it. Roles are `ADMIN` and `ROOMMATE`. Every household call needs a valid session for an active roommate, and admin actions check the role on the server.
- An admin cannot disable, demote or sign out their own account through management, and one sign-in-capable admin must always remain.
- Username: 3 to 32 lowercase letters, digits, `.`, `_` or `-`, starting with a letter. Password: 10 to 128 characters. Five wrong passwords lock the account for 15 minutes. Failures use one generic message.
- A temporary password lasts 72 hours and must be changed at the first sign-in.
- A session is signed and kept in the browser's localStorage, so closing the app or restarting the browser keeps the person signed in where the browser keeps that storage. If localStorage is blocked, a copy in sessionStorage survives a refresh, and without any storage the session lasts for that visit. The page asks the browser to keep its storage and never stores a password. A stored session that has passed its expiry is forgotten and the sign-in screen says so. Only the server ending the session, its expiry or Sign out clears it; a network error never does. It ends after 60 days without activity, and in any case six months after sign-in. Signing in records activity under the lock; signing in after 60 quiet days also ends every older token, so an expired one cannot revive. Activity is a call the person makes; background checks (such as the Telegram connection check) do not count. The server records the last activity in `ROOMMATES.last_active_at` at most once a day, so it is account-wide, not per device. Sign-out ends every session; the page says "signed out on this device" at once and "signed out everywhere" only once the server confirmed it, otherwise it offers a retry. Password change, admin reset, disabling sign-in and deactivation revoke it. An older token keeps the expiry it was issued with.
- Welcome card: shown once per member, after the first sign-in and any required password change. Dismissing it ("Got it" or "Open Help & Guide") is stored in `ROOMMATES.welcome_sent_at` by the member's own call (the member comes from the session; no ID is sent), so it stays gone on every device. A blank value shows it; an admin can fill the cell to hide it for a member. Help & Guide stays in the profile menu. Code: `MemberApi.js` (`dismissWelcome_`), tests: `memberApi.test.js`.
- Password recovery (opt-in): a 6-digit code emailed to a registered address that belongs to exactly one active roommate with a sign-in. Replies are identical for every address. A code lasts 10 minutes and 5 tries, only the newest works, and a new password revokes all sessions. Limits: 1 minute between emails, 5 requests per address per hour and 30 per household per hour.
- Invitation sign-up: an admin creates one invitation for an active roommate who has no account. The 16-character code is shown once, stored only as a keyed hash, lasts 72 hours, works once, and a newer invitation replaces the older. The admin can send a personal link (the app's `APP_URL` with `?invite=<code>`) instead of the bare code. It opens the sign-up form with the code filled in and creates nothing by itself. Without it the roommate enters the code under "Have an invitation?". Either way they give the code, the email address the roster holds for them, and a username and password that follow the rules above. The account is always `ROOMMATE`. Expiry, use and the roommate's state are checked under the lock with the current time, again after the password is hashed. Every problem with the code or email gets one answer, and five wrong emails use the code up (kept in the Sheet). Registration attempts are limited to 20 an hour for the household, counted in the script cache, which can lose counts. No email or message is sent; the admin hands over the link or the code.
- Monitoring is optional and admin-only. It uses a separate Sheet per environment, claimed on first use only while it is empty (a new Sheet's blank sheet is fine). It refuses another environment's Sheet, the household Sheet, and any unmarked Sheet that already has content. Rows older than 30 days are deleted, and a monitoring failure never affects the app.
- Code: `Auth.js`, `AuthApi.js`, `Accounts.js`, `AdminApi.js`, `PasswordRecovery.js`, `Invitations.js`, `Monitor.js`, `MonitorStore.js`, `MonitorReport.js`. Tests: `auth.test.js`, `authApi.test.js`, `accounts.test.js`, `adminApi.test.js`, `authorization.test.js`, `passwordRecovery.test.js`, `invitations.test.js`, `monitorStore.test.js`.

## Open points

Not settled by the code:

- Which roommate holds which position, and the real start date of the rotation, are Sheet data and must be checked in the live Sheet.
