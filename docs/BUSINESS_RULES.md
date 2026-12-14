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

## House Talk

- One household chat. Plain text of 1 to 1,000 characters. Emoji sequences are kept; control and invisible characters are rejected or removed. The UI itself uses no decorative emoji.
- The latest 30 messages load, with cursor paging for older ones.
- Only the author can delete a message, admins included. Deletion is soft: the text stays in the Sheet and the Sheet owner can read it.
- The same sender and text within 15 seconds is stored once. Each member can post 10 new messages per minute, and deleted messages still count.
- The page polls every 30 seconds only while Chat is visible, never with overlapping calls, and keeps the draft and the scroll position.
- Stored text carries an invisible prefix so Sheets does not treat it as a number or formula. It is removed on read, and the UI escapes it.
- There is no private chat and no two-way Telegram sync.
- Code: `Messages.js`, `ChatView.html`. Tests: `messages.test.js`.

## Feedback

- Any signed-in member can send feedback: a category (Bug, Performance, Suggestion or Other) and plain text of 1 to 1,000 characters. The page name and the app version are attached automatically. Nothing else is collected: no token, password or diagnostics. There are no attachments and no notifications.
- A report starts `open`. Only admins can list reports and mark them `resolved` or reopen them. The author is the signed-in member, never a value from the browser.
- The same member, text, category and page within 60 seconds is stored once. Each member can send 5 reports per 10 minutes.
- Stored text carries the same invisible prefix as House Talk and is escaped when shown.
- Code: `Feedback.js`, `FeedbackView.html`. Tests: `feedback.test.js`.

## Telegram

- Friday reminder: one weekly trigger, Friday 09:00 to 10:00 Berlin. The handler acts only on a Berlin Friday between 08:30 and 12:00. It names the current cleaner, overdue context and the next cleaner.
- One delivery per reminder week. The run claims the week before sending. If Telegram confirms, the week is `sent`. A certain failure is `failed` and the week is released. An uncertain result is `unconfirmed` and is never retried automatically: check the group, and send by hand if nothing arrived.
- Chat notifications are opt-in. They run after a new unique message is stored and outside the lock, are never retried, and a failure never affects the message. The preview goes to the Telegram group only with the household's consent.
- Code: `Reminder.js`, `Telegram.js`, `ChatNotify.js`. Tests: `reminder.test.js`, `telegram.test.js`, `chatNotify.test.js`.

## Accounts and access

- No public sign-up. Roles are `ADMIN` and `ROOMMATE`. Every household call needs a valid session for an active roommate, and admin actions check the role on the server.
- An admin cannot disable, demote or sign out their own account through management, and one sign-in-capable admin must always remain.
- Username: 3 to 32 lowercase letters, digits, `.`, `_` or `-`, starting with a letter. Password: 10 to 128 characters. Five wrong passwords lock the account for 15 minutes. Failures use one generic message.
- A temporary password lasts 72 hours and must be changed at the first sign-in.
- A session is signed, fixed at 30 days from sign-in (not sliding) and kept in the browser's localStorage. Sign-out, password change, admin reset, disabling sign-in and deactivation revoke it. An older token keeps the expiry it was issued with.
- Password recovery (opt-in): a 6-digit code emailed to a registered address that belongs to exactly one active roommate with a sign-in. Replies are identical for every address. A code lasts 10 minutes and 5 tries, only the newest works, and a new password revokes all sessions. Limits: 1 minute between emails, 5 requests per address per hour and 30 per household per hour.
- Monitoring is optional and admin-only. It uses a separate Sheet per environment, claimed on first use, and refuses another environment's Sheet, the household Sheet or one with foreign sheets. Rows older than 30 days are deleted, and a monitoring failure never affects the app.
- Code: `Auth.js`, `AuthApi.js`, `Accounts.js`, `AdminApi.js`, `PasswordRecovery.js`, `Monitor.js`, `MonitorStore.js`, `MonitorReport.js`. Tests: `auth.test.js`, `authApi.test.js`, `accounts.test.js`, `adminApi.test.js`, `authorization.test.js`, `passwordRecovery.test.js`.

## Open points

Not settled by the code:

- Which roommate holds which position, and the real start date of the rotation, are Sheet data and must be checked in the live Sheet.
