/**
 * The scheduled cleaning reminders: one daily time-driven trigger (REMINDER_HOUR, Europe/Berlin) runs runFridayReminder,
 * which reuses Telegram.js for the message and the send. On a Berlin Friday it sends the Friday reminder. On any other
 * day it sends an overdue reminder, but only while the current turn is overdue, on every second day after its deadline
 * (day 2, 4, 6 ... counted from the Monday the turn was due) and never on a Friday, which the Friday reminder covers. The message is private: it goes to the
 * roommate who holds the current turn (swaps, vacation skips and the rotation applied), in their own chat from
 * RENT_TELEGRAM_CHATS. Without such a chat nothing is sent, and it never falls back to a group. The handler keeps its
 * name from when the reminder went to a household chat, so the installed trigger still points at it.
 *
 * Exactly once per reminder week (the Berlin date of that Friday) and turn, and once per overdue turn and day. A turn is
 * identified by its due day and rotation owner, never by who holds it, so a swap does not buy a second message. Before
 * sending, the run claims the period in the Script Property REMINDER_STATE (Friday) or OVERDUE_REMINDER_STATE (overdue)
 * under the script lock ({ week, turn, status, at }), so a second or concurrent execution sends nothing. After the claim
 * the send rebuilds the reminder and refuses (a released claim) if the turn or the recipient is no longer the claimed one.
 * Limit: that recheck and the Telegram request are not one atomic step, so a swap saved in those milliseconds can still
 * reach the previous holder once. After the send the claim becomes:
 *   sent         Telegram confirmed it.
 *   failed       certainly not delivered (not configured, rejected, 4xx, no private chat for the recipient, the message
 *                could not be built): the week is released, so running it again may send.
 *   unconfirmed  it may have been delivered (no answer, 5xx, unreadable answer): never retried automatically. The
 *                owner asks the recipient and, if nothing arrived, deletes REMINDER_STATE before running it again.
 * A dry run (DEV by default) never reads or writes REMINDER_STATE and never records a vacation skip (it plans them in
 * memory), so it cannot use up the real week or change the Sheet.
 *
 * It also acts only on a Berlin Friday between 08:30 and 12:00, so even a valid trigger event cannot send early or late.
 *
 * runFridayReminder has to be a top-level function for the trigger, so the browser could name it; it refuses unless it
 * was started by this project's own reminder trigger. Installing and removing the trigger are private helpers, reached
 * only through the temporary editor wrappers.
 */
const REMINDER_HANDLER = 'runFridayReminder';
const REMINDER_HOUR = 9; // 09:00-10:00 Berlin, whatever the season
const REMINDER_TIME_ZONE = 'Europe/Berlin';
const REMINDER_STATE_KEY = 'REMINDER_STATE';
const OVERDUE_STATE_KEY = 'OVERDUE_REMINDER_STATE';
const OVERDUE_FIRST_DAY = 2; // the first overdue reminder comes this many days after the deadline, then every second day
const REMINDER_RETRY_STATUSES = ['failed'];
// The trigger fires 09:00-10:00 Berlin but can run late; outside 08:30-12:00 Berlin on a Friday the run does nothing.
const REMINDER_WINDOW_START_MINUTE = 8 * 60 + 30;
const REMINDER_WINDOW_END_MINUTE = 12 * 60;

/** Trigger handler. `event` is the time-driven trigger's event object; anything else is refused. */
function runFridayReminder_(event) {
  if (!isReminderTrigger_(event)) {
    console.log('Reminder refused: not started by the reminder trigger.');
    return { ok: false, error: 'NOT_A_TRIGGER' };
  }
  // Decided here, before any window or eligibility check: a preview, whatever its path, writes nothing to the monitoring spreadsheet.
  if (reminderDryRun_()) monitorQuiet_();
  const result = runScheduledReminder_(new Date());
  monitorDetail_([result.skipped, result.status, result.dryRun ? 'dry_run' : ''].filter(Boolean).join(' '));
  return result;
}

function isReminderTrigger_(event, handler) {
  const expected = handler || REMINDER_HANDLER;
  if (!event || typeof event !== 'object' || typeof event.triggerUid !== 'string' || !event.triggerUid) return false;
  try {
    return ScriptApp.getProjectTriggers().some(function (trigger) {
      return trigger.getUniqueId() === event.triggerUid && trigger.getHandlerFunction() === expected;
    });
  } catch (error) {
    return false;
  }
}

/** The reminder week: the Berlin calendar date of the Friday, "YYYY-MM-DD". */
function reminderWeek_(now) {
  return new Date(berlinDay_(now.getTime()) * CALENDAR_DAY_MS).toISOString().slice(0, 10);
}

function isBerlinFriday_(now) {
  return new Date(berlinDay_(now.getTime()) * CALENDAR_DAY_MS).getUTCDay() === 5;
}

/** True from 08:30 up to (not including) 12:00 Berlin time. */
function isReminderWindow_(now) {
  const local = now.getTime() + berlinOffsetMs_(now.getTime());
  const minute = Math.floor((((local % CALENDAR_DAY_MS) + CALENDAR_DAY_MS) % CALENDAR_DAY_MS) / 60000);
  return minute >= REMINDER_WINDOW_START_MINUTE && minute < REMINDER_WINDOW_END_MINUTE;
}

function readReminderState_(stateKey) {
  try {
    const state = JSON.parse(PropertiesService.getScriptProperties().getProperty(stateKey || REMINDER_STATE_KEY) || 'null');
    return state && typeof state.week === 'string' && typeof state.status === 'string' ? state : null;
  } catch (error) {
    return null; // an unreadable value counts as no claim; it is replaced by the next real run
  }
}

function writeReminderState_(week, status, now, stateKey, turn) {
  PropertiesService.getScriptProperties().setProperty(stateKey || REMINDER_STATE_KEY, JSON.stringify({ week: week, turn: turn || '', status: status, at: now.toISOString() }));
}

/** Under the script lock: claims `week` unless a run already sent, is sending or may have sent it. Returns the claim result. */
function claimReminderWeek_(week, now, stateKey, turn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return { claimed: false, reason: 'BUSY' };
  try {
    const state = readReminderState_(stateKey);
    // A claim without a turn (written before turns were recorded) covers the whole period.
    if (state && state.week === week && (!state.turn || state.turn === turn) && REMINDER_RETRY_STATUSES.indexOf(state.status) === -1) {
      return { claimed: false, reason: state.status === 'sent' ? 'ALREADY_SENT' : state.status === 'sending' ? 'IN_PROGRESS' : 'UNCONFIRMED' };
    }
    writeReminderState_(week, 'sending', now, stateKey, turn);
    return { claimed: true };
  } finally {
    lock.releaseLock();
  }
}

/** Under the script lock again: records how the claimed week ended. Never throws (the result is logged as a code). */
function finishReminderWeek_(week, status, now, stateKey, turn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    // The claim stays "sending", which also blocks any retry: the safe outcome.
    console.error('REMINDER_STATE_NOT_SAVED');
    return;
  }
  try {
    const state = readReminderState_(stateKey);
    if (state && state.week === week && (state.turn || '') === (turn || '')) writeReminderState_(week, status, now, stateKey, turn);
  } finally {
    lock.releaseLock();
  }
}

/**
 * The weekly run. Never throws. Returns { ok, week, dryRun?, skipped?, status?, error?, text? }:
 *   skipped NOT_OVERDUE_DAY | OUTSIDE_WINDOW | ALREADY_SENT | IN_PROGRESS | UNCONFIRMED  nothing was sent
 *   status  sent | failed | unconfirmed                             what happened to this week's message
 */
function runScheduledReminder_(now) {
  const week = reminderWeek_(now);
  if (!isReminderWindow_(now)) return { ok: true, week: week, skipped: 'OUTSIDE_WINDOW' };
  const friday = isBerlinFriday_(now);
  let config;
  try {
    config = readTelegramConfig_();
  } catch (error) {
    console.error('REMINDER_NOT_CONFIGURED');
    return { ok: false, week: week, error: 'REMINDER_NOT_CONFIGURED' };
  }
  // The same locked reconciliation a page load does, so the message names who really cleans this weekend. A dry run
  // writes nothing: the reminder plans the same skips in memory.
  if (!config.dryRun) applyVacationSkips_();

  let built;
  try {
    built = buildFridayReminder_(SheetDb.listMany(ROTATION_SHEETS), now, '');
  } catch (error) {
    console.error(error.code || 'REMINDER_NOT_BUILT');
    return { ok: false, week: week, error: 'REMINDER_NOT_BUILT' };
  }
  // What this run decided to send; the send checks it again.
  let period = week;
  let stateKey = REMINDER_STATE_KEY;
  let options = { turn: built.key, recipientId: built.recipient ? built.recipient.roommate_id : '' };
  // Not a Friday: only an overdue turn on its reminder day sends, once per turn and day, and only as a Friday reminder never would.
  if (!friday) {
    if (!overdueReminderDue_(built)) return { ok: true, week: week, skipped: 'NOT_OVERDUE_DAY' };
    period = 'overdue:' + berlinDay_(now.getTime()) + ':' + built.key;
    stateKey = OVERDUE_STATE_KEY;
    options.overdueOnly = true;
  }

  if (config.dryRun) {
    const dry = sendFridayReminder_(options);
    return { ok: dry.ok, week: week, dryRun: true, text: dry.text, button: dry.button, error: dry.error, missing: dry.missing };
  }

  const claim = claimReminderWeek_(period, now, stateKey, options.turn);
  if (!claim.claimed) {
    console.log('Reminder skipped: ' + claim.reason);
    return { ok: claim.reason !== 'BUSY', week: week, skipped: claim.reason };
  }
  const sent = sendFridayReminder_(options);
  const status = sent.delivered === 'yes' ? 'sent' : sent.delivered === 'no' ? 'failed' : 'unconfirmed';
  finishReminderWeek_(period, status, new Date(), stateKey, options.turn);
  console.log('Reminder ' + week + ': ' + status);
  return { ok: sent.ok, week: week, dryRun: false, status: status, error: sent.error };
}

// ---------- installing (owner only, through the editor wrappers) ----------

function reminderTriggers_() {
  return ScriptApp.getProjectTriggers().filter(function (trigger) {
    return trigger.getHandlerFunction() === REMINDER_HANDLER;
  });
}

/** Replaces any reminder trigger with exactly one: daily, REMINDER_HOUR, Europe/Berlin. Sends nothing; the run itself decides what a day needs. */
function installFridayReminder_() {
  assertMaintenanceAllowed_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw appError_('BUSY', 'Another save is running. Try again in a moment.');
  try {
    reminderTriggers_().forEach(function (trigger) {
      ScriptApp.deleteTrigger(trigger);
    });
    ScriptApp.newTrigger(REMINDER_HANDLER).timeBased().everyDays(1).atHour(REMINDER_HOUR).inTimezone(REMINDER_TIME_ZONE).create();
  } finally {
    lock.releaseLock();
  }
  const summary = 'Cleaning reminder scheduled: daily between ' + REMINDER_HOUR + ':00 and ' + (REMINDER_HOUR + 1) + ':00 Berlin time; it sends on Fridays and, while a turn is overdue, every second day after its deadline.';
  console.log(summary);
  return summary;
}

function removeFridayReminder_() {
  assertMaintenanceAllowed_();
  const triggers = reminderTriggers_();
  triggers.forEach(function (trigger) {
    ScriptApp.deleteTrigger(trigger);
  });
  const summary = triggers.length ? 'Friday reminder removed.' : 'There was no Friday reminder to remove.';
  console.log(summary);
  return summary;
}
