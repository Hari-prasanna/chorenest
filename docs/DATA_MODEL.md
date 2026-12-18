# Data model

See the [data dictionary](DATA_DICTIONARY.md) for column types, formats and examples.

## Household database

Each table is a tab in the household spreadsheet. Apps Script manages the primary keys and relationships. In the table below, `roommate_id` points to `ROOMMATES`.

| Table | Primary key | Purpose and key relationships |
| --- | --- | --- |
| `ROOMMATES` | `roommate_id` | Household roster and sign-in state. `active` controls participation, and `role` controls account permissions. |
| `ROTATION` | `rotation_id` | One slot per participating roommate. `roommate_id` identifies the slot owner and `position` sets the order. |
| `CLEANING_LOGS` | `log_id` | Turn history by `due_date` and `outcome`. `rotation_id` links to the original slot, `roommate_id` to the assignee, and optional `swap_id` to `SWAPS`. An optional `photo_file_id` points to a private Drive file. |
| `SWAPS` | `swap_id` | Requests to exchange two turns. `from_roommate_id` and `to_roommate_id` point to `ROOMMATES`, each with a corresponding due date. `status` tracks the request. |
| `VACATIONS` | `vacation_id` | Dates away for a `roommate_id`. `start_date` is the first day away, `return_date` the first day back, and `cancelled_at` marks a cancellation. |
| `FEEDBACK` | `feedback_id` | Reports from a `roommate_id`. `category` groups reports and `status` tracks resolution. |
| `RENT_PAYMENTS` | `payment_id` | Self-reported payments by `roommate_id` and `month`. Multiple payments can share a month. `amount_cents` stores whole euro cents. |
| `RENT_STATUS` | `status_id` | At most one rent status per `roommate_id` and `month`. This tracks monthly confirmation and reminder pauses independently of payments. |
| `PASSWORD_RESETS` | `reset_id` | One reusable password recovery row per `roommate_id`. Stores a code hash and expiry. |
| `INVITATIONS` | `invitation_id` | One reusable sign-up invitation row per `roommate_id`. Stores a token hash and expiry. |
| `TELEGRAM_PAIRINGS` | `pairing_id` | One reusable chat verification row per `roommate_id`. The verified chat goes in `ROOMMATES.telegram_chat_id`. |

### Legacy table

| Table | Primary key | Why it remains |
| --- | --- | --- |
| `MESSAGES` | `message_id` | Preserves retired House Talk rows linked by `roommate_id`. Database setup still checks the schema. |

## Monitoring database

Optional monitoring uses its own spreadsheet and trims rows older than 30 days. Hourly counts are approximate.

| Table | What a row represents |
| --- | --- |
| `EVENTS` | A selected event such as a fault, sign-in or admin action. `logged_at`, `request_id` and `error_code` help trace it. |
| `HOURLY` | Call counts, errors and timings by UTC `hour` and `operation`. |
| `ACTIVITY` | Call count and `last_seen` by UTC `hour` and `member_id`, which refers to a household `roommate_id`. |

## DEV and PROD

Each environment has its own Apps Script project, household spreadsheet and private photo folder. If monitoring is enabled, it also has its own monitoring spreadsheet. Spreadsheet markers prevent the app from opening another environment’s database.
