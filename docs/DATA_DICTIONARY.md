# Data dictionary

## Reading the tables

- **Text**, **Boolean** and **Number** describe cell values. **Integer** means a whole-number cell.
- **Date/time** is a Sheets date-time value read by Apps Script as a `Date`. Household examples use Europe/Berlin. Monitoring hours use UTC, and the `Z` in those examples marks UTC.
- **Prefixed text** starts with an invisible zero-width space (`U+200B`) so Sheets keeps the value as text. Examples show the visible part.
- *Blank* means an empty cell. *Hidden* marks sensitive examples, and short household IDs stand in for generated IDs. All examples are fictional.

## Household sheets

### `ROOMMATES`

`ROOMMATES` works like a household address book with a sign-in card for each member.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `roommate_id` | Text | Primary key for the roommate. | `member-a` |
| `member_code` | Text | Identifies the member by a roster code made of three uppercase letters, a hyphen and at least three digits. | `EXM-001` |
| `name` | Text | Holds the member’s display name. | `Mira Example` |
| `email` | Text | Holds the member’s lower-case email address. | `mira@example.com` |
| `telegram_username` | Text | Holds an optional Telegram handle without the leading `@`. | `mira_example` |
| `active` | Boolean | Marks whether the roommate can participate in the household app. | `TRUE` |
| `welcome_sent_at` | Date/time | When the member dismissed the welcome card in the app (set once, by the member's own call). Blank means the card still shows at their next visit. No message is sent. Fill it by hand to hide the card for a member. | *Blank* |
| `created_at` | Date/time | Records when the roommate row was added. | `2028-01-03 10:00` |
| `username` | Text | Holds the lower-case sign-in name, which can be blank before setup. | `mira.example` |
| `role` | Text | Holds `ADMIN` or `ROOMMATE` and can be blank before sign-in setup. | `ROOMMATE` |
| `password_hash` | Text | Holds the password verifier as a salted PBKDF2 hash with a secret pepper, or stays blank if sign-in is unavailable. | *Hidden* |
| `must_change_password` | Boolean | Requires a password change when true and can be blank before sign-in setup. | `FALSE` |
| `session_version` | Integer | Invalidates older sessions when incremented and defaults to zero when blank. | `2` |
| `failed_logins` | Integer | Counts failed sign-in checks toward the next lockout and defaults to zero when blank. | `1` |
| `locked_until` | Date/time | Records when a sign-in lock ends and is blank when no lock is recorded. | *Blank* |
| `password_expires_at` | Date/time | Records the temporary password’s expiry and can be blank for a regular password. | *Blank* |
| `avatar` | Text | Identifies a bundled avatar, with the member’s initial shown when blank. | `moon` |
| `telegram_chat_id` | Integer | Holds the positive ID of the linked private Telegram chat and is blank until one is saved to the row. | *Hidden* |
| `last_active_at` | Date/time | Records the last saved sign-in or qualifying app activity and can be blank before either is recorded. | `2028-02-05 11:15` |

### `ROTATION`

`ROTATION` works like a chore wheel with a numbered place for each person in the queue.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `rotation_id` | Text | Primary key for the rotation slot. | `slot-a` |
| `position` | Number | Sets the slot’s unique place in the rotation, ordered from lowest to highest. | `1` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the slot’s owner. | `member-a` |
| `created_at` | Date/time | Records when the slot was added, with the earliest slot timestamp anchoring the schedule before the first log. | `2028-01-03 10:00` |

### `CLEANING_LOGS`

`CLEANING_LOGS` works like a checklist that keeps a record of how each turn ended.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `log_id` | Text | Primary key for the cleaning log. | `log-a` |
| `rotation_id` | Text | Foreign key to `ROTATION.rotation_id` for the original slot. | `slot-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the assignee, who may be covering a swap. | `member-a` |
| `swap_id` | Text | Optional foreign key to `SWAPS.swap_id` for the applied swap. | *Blank* |
| `due_date` | Date/time | Marks the turn’s deadline at Berlin midnight as Sunday ends. | `2028-02-07 00:00` |
| `outcome` | Text | Records `completed` for a cleaning, `admin_resolved` for an owner closure or `vacation_skipped` for a vacation skip. | `completed` |
| `resolved_at` | Date/time | Records when the turn was completed, closed or skipped. | `2028-02-06 15:10` |
| `completed_at` | Date/time | Records when cleaning was marked done and is blank for other outcomes. | `2028-02-06 15:10` |
| `notes` | Text | Holds an optional completion note or a required reason for other outcomes, with the vacation ID embedded for a skip. | `Marked done in ChoreNest by the signed-in roommate.` |
| `created_at` | Date/time | Records when the log row was added. | `2028-02-06 15:10` |
| `photo_file_id` | Text | Optionally points to a private Drive file for a completed cleaning. | `example-photo-file` |

### `SWAPS`

`SWAPS` works like a pair of shift-trade slips joined into one request.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `swap_id` | Text | Primary key for the swap request. | `swap-a` |
| `from_roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the requester. | `member-a` |
| `to_roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the recipient. | `member-b` |
| `from_due_date` | Date/time | Records the requester’s original turn deadline at Berlin midnight as Sunday ends. | `2028-02-14 00:00` |
| `to_due_date` | Date/time | Records the recipient’s original turn deadline at Berlin midnight as Sunday ends. | `2028-02-21 00:00` |
| `status` | Text | Tracks the request as `pending`, `accepted`, `declined` or `cancelled`. | `pending` |
| `created_at` | Date/time | Records when the swap request was added. | `2028-02-08 18:20` |

### `VACATIONS`

`VACATIONS` works like a shared calendar where roommates mark the days they’ll be away.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `vacation_id` | Text | Primary key for the vacation. | `vacation-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the roommate taking the vacation. | `member-b` |
| `start_date` | Date/time | Marks Berlin midnight at the start of the first day away. | `2028-03-10 00:00` |
| `return_date` | Date/time | Marks Berlin midnight at the start of the first day back. | `2028-03-14 00:00` |
| `created_at` | Date/time | Records when the vacation was added. | `2028-02-10 09:00` |
| `cancelled_at` | Date/time | Records when the vacation was cancelled and is blank while the plan stands. | *Blank* |

### `MESSAGES` (legacy)

`MESSAGES` works like a saved noticeboard from the retired House Talk feature.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `message_id` | Text | Primary key for the old message. | `message-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the author. | `member-a` |
| `message_text` | Prefixed text | Holds the original message body. | `Spare sponges are under the sink.` |
| `created_at` | Date/time | Records when the message was posted. | `2028-01-09 19:30` |
| `deleted_at` | Date/time | Records when a message was marked deleted and is blank for messages left up. | *Blank* |

### `PASSWORD_RESETS`

`PASSWORD_RESETS` works like a claim desk that keeps one current recovery slip per member.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `reset_id` | Text | Primary key for the reusable password reset row. | `reset-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the account being recovered. | `member-a` |
| `code_hash` | Text | Holds a keyed hash for checking the recovery code and clears after use or too many wrong guesses. | *Hidden* |
| `expires_at` | Date/time | Records when the code expires and clears when the hash is cleared. | `2028-02-09 12:10` |
| `attempts` | Integer | Counts wrong code guesses for the current reset and can be blank in stored rows. | `0` |
| `sent_at` | Date/time | Records when the latest code was issued for email and starts the resend cooldown. | `2028-02-09 12:00` |
| `created_at` | Date/time | Records when the reusable row was first added. | `2028-02-09 12:00` |

### `FEEDBACK`

`FEEDBACK` works like a suggestion box whose slips can be marked resolved and reopened.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `feedback_id` | Text | Primary key for the feedback report. | `feedback-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the reporter. | `member-b` |
| `category` | Text | Classifies the report as `bug`, `performance`, `suggestion` or `other`. | `suggestion` |
| `message` | Prefixed text | Holds the report body. | `Please make the date easier to spot.` |
| `page` | Text | Names the source page as `schedule`, `plans`, `history`, `rent`, `admin` or the retained `chat` value. | `schedule` |
| `app_version` | Prefixed text | Records the version reported by the app, with plain text also readable in older rows. | `2.4.0` |
| `status` | Text | Marks the report `open` or `resolved`. | `open` |
| `created_at` | Date/time | Records when the report was added. | `2028-02-10 12:30` |
| `resolved_at` | Date/time | Records when the report was resolved and clears if it is reopened. | *Blank* |

### `RENT_PAYMENTS`

`RENT_PAYMENTS` works like a ledger where roommates write down each payment they report.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `payment_id` | Text | Primary key for the report, derived for new payments so a retry uses the same ID. | `rp1-illustrative-id` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the payer. | `member-a` |
| `month` | Prefixed text | Identifies the rent month in `YYYY-MM` format. | `2028-02` |
| `amount_cents` | Integer | Records the reported payment in whole euro cents. | `24500` |
| `comment` | Prefixed text | Holds the payer’s optional comment. | `First installment.` |
| `status` | Text | Records `pending` for reported, `acknowledged` for a legacy approval or `cancelled` for a withdrawn report. | `pending` |
| `created_at` | Date/time | Records when the payment report was added. | `2028-02-02 09:15` |
| `acknowledged_by` | Text | Foreign key to `ROOMMATES.roommate_id` for the approver on legacy `acknowledged` rows, blank otherwise. | *Blank* |
| `acknowledged_at` | Date/time | Records the approval time on legacy `acknowledged` rows and is blank otherwise. | *Blank* |
| `cancelled_at` | Date/time | Records when the report was cancelled and is blank for other statuses. | *Blank* |

### `RENT_STATUS`

`RENT_STATUS` works like a monthly check-in card where each roommate says where their rent stands.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `status_id` | Text | Primary key for the monthly status row. | `rent-status-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the member who set the status. | `member-a` |
| `month` | Prefixed text | Identifies the `YYYY-MM` rent month, with at most one row per member and month. | `2028-02` |
| `status` | Text | Records `update_needed` (the default with reminders on), `later_arrangement`, `personal_circumstances`, `landlord_direct`, `rent_handled` or `paid` (paid in full). | `later_arrangement` |
| `pause_until` | Date/time | Holds Berlin midnight when reminders resume, with a blank keeping reminders on for `update_needed` and off for other statuses that month. | `2028-02-20 00:00` |
| `comment` | Prefixed text | Holds the member’s optional note about the monthly status. | `I’ll follow up next week.` |
| `created_at` | Date/time | Records when the monthly status row was first added. | `2028-02-06 08:35` |
| `updated_at` | Date/time | Records when the monthly status was last saved with a change, including its initial save. | `2028-02-10 09:40` |

### `INVITATIONS`

`INVITATIONS` works like a guest list that keeps one active sign-up pass per invited roommate.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `invitation_id` | Text | Primary key for the reusable invitation row. | `invite-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the invitee. | `member-c` |
| `token_hash` | Text | Holds a keyed hash for checking the invitation code and clears after use or too many wrong-email attempts. | *Hidden* |
| `expires_at` | Date/time | Records when the invitation expires and clears when the hash is cleared. | `2028-02-14 11:00` |
| `attempts` | Integer | Counts wrong-email submissions against the invitation and can be blank in stored rows. | `1` |
| `created_at` | Date/time | Records when the reusable row was first added. | `2028-02-11 11:00` |

### `TELEGRAM_PAIRINGS`

`TELEGRAM_PAIRINGS` works like a claim ticket that links a private Telegram chat to the roommate who verifies it.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `pairing_id` | Text | Primary key for the reusable pairing row. | `pairing-a` |
| `roommate_id` | Text | Foreign key to `ROOMMATES.roommate_id` for the member linking a chat. | `member-b` |
| `token_hash` | Text | Holds a keyed hash for checking the start-link token and clears when Telegram Start is accepted. | *Hidden* |
| `expires_at` | Date/time | Records when the start link expires and clears when Telegram Start is accepted. | *Blank* |
| `created_at` | Date/time | Records when the reusable row was first added. | `2028-02-12 16:00` |
| `chat_id` | Integer | Holds the positive private chat ID awaiting verification and is blank outside the code step. | *Hidden* |
| `code_hash` | Text | Holds a keyed hash for checking the Telegram verification code and is blank outside the code step. | *Hidden* |
| `code_expires_at` | Date/time | Records when the Telegram code expires and is blank outside the code step. | `2028-02-12 16:12` |
| `attempts` | Integer | Counts wrong Telegram code guesses and is blank outside the code step. | `0` |

## Monitoring sheets

Monitoring writes formula-like strings as literal text by adding a leading apostrophe.

### `EVENTS`

`EVENTS` works like an incident notebook that logs selected app actions and failures.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `logged_at` | Date/time | Records when the event was written to the sheet. | `2028-02-12T15:22:05Z` |
| `environment` | Text | Labels the event `DEV` or `PROD`, with `UNKNOWN` when the logger cannot read a valid environment. | `DEV` |
| `request_id` | Text | Correlates events and execution logs for the same request and can be blank for a standalone event. | `0abc1234def5` |
| `severity` | Text | Classifies the event as `info`, `warn` or `error`. | `warn` |
| `event` | Text | Identifies the event kind, such as `api`, `sign_in_locked` or `monitor_cap_reached`. | `sign_in_locked` |
| `operation` | Text | Names the observed operation when the event belongs to a request. | `signIn` |
| `outcome` | Text | Records `ok` for success or `error` for an unsuccessful event. | `error` |
| `error_code` | Text | Holds the failure code and is blank when no code applies. | `ACCOUNT_LOCKED` |
| `duration_ms` | Integer | Holds elapsed request time in milliseconds for API records and can be blank for other events. | *Blank* |
| `member_id` | Text | Foreign key to the same environment’s `ROOMMATES.roommate_id` when the event has a known member. | `member-a` |
| `service` | Text | Names the service for a specific event or lists failed services for an API record, with blank when none is recorded. | *Blank* |
| `detail` | Text | Holds a short redacted explanation when one is available. | *Blank* |

### `HOURLY`

`HOURLY` works like an hourly tally sheet with one line for each app operation in the spreadsheet’s environment.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `hour_start` | Date/time | Records the start of the UTC hour as a date and time. | `2028-02-12T15:00:00Z` |
| `hour` | Integer | Encodes the UTC hour as `YYYYMMDDHH` and pairs with `operation` as the logical key within the environment. | `2028021215` |
| `environment` | Text | Identifies the spreadsheet’s environment as `DEV` or `PROD`. | `DEV` |
| `operation` | Text | Names the observed operation and pairs with `hour` as the logical key within the environment. | `signIn` |
| `calls` | Integer | Counts calls to the operation in the hour. | `20` |
| `errors` | Integer | Counts unsuccessful calls, including refused requests. | `2` |
| `faults` | Integer | Counts unsuccessful calls classified as server faults. | `1` |
| `success_rate` | Number | Stores the successful share as a fraction from zero to one rounded to three decimal places, or blank with zero calls. | `0.9` |
| `avg_ms` | Integer | Stores the average duration rounded to whole milliseconds, or blank with zero calls. | `45` |
| `max_ms` | Integer | Stores the longest call duration in milliseconds. | `128` |

### `ACTIVITY`

`ACTIVITY` works like a sign-in sheet that tallies observed calls for each member by the hour.

| Column | Type | Meaning | Example |
| --- | --- | --- | --- |
| `hour_start` | Date/time | Records the start of the UTC hour as a date and time. | `2028-02-12T15:00:00Z` |
| `hour` | Integer | Encodes the UTC hour as `YYYYMMDDHH` and pairs with `member_id` as the logical key within the environment. | `2028021215` |
| `environment` | Text | Identifies the spreadsheet’s environment as `DEV` or `PROD`. | `DEV` |
| `member_id` | Text | Foreign key to the same environment’s `ROOMMATES.roommate_id` and part of the logical key with `hour`. | `member-a` |
| `calls` | Integer | Counts observed calls attributed to the member in that hour. | `4` |
| `last_seen` | Date/time | Records when the most recent counted call for the member finished in that hour. | `2028-02-12T15:42:25Z` |
