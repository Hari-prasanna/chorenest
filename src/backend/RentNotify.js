/**
 * Private Telegram notifications for rent. Everything here is private (trailing "_"); only the trigger entry point
 * runRentReminder is top-level (see Endpoints.js). Rules: docs/BUSINESS_RULES.md#rent-notifications.
 *
 * Script Properties (all per environment):
 *   RENT_NOTIFICATIONS_ENABLED  "true" turns rent notifications on. Anything else, or nothing, leaves them off.
 *   RENT_TELEGRAM_CHATS         JSON object { "<member code>": "<private chat ID>" }. The IDs are checked by hand: only a
 *                               positive number (a one-to-one chat with the bot) is accepted. The household chat, a
 *                               channel name, a negative ID and an ID listed for two people are all dropped, so a
 *                               message can never reach the group or the wrong person.
 *   The bot token and TELEGRAM_DRY_RUN are the ones Telegram.js reads (DEV is a dry run unless it says "false").
 *
 * A dry run builds the real message and sends nothing, writes no state and returns counts and the text. Sending reuses
 * sendTelegramMessage_, which never throws and never takes the script lock. A Telegram problem is reported as a short
 * code and cannot change a payment or a status. Logs and results hold fixed codes and counts only: no token, chat ID,
 * name, amount or comment.
 */
const RENT_NOTIFY_ENABLED_PROPERTY = 'RENT_NOTIFICATIONS_ENABLED';
const RENT_CHATS_PROPERTY = 'RENT_TELEGRAM_CHATS';
const RENT_REMINDER_HANDLER = 'runRentReminder';
const RENT_REMINDER_STATE_KEY = 'RENT_REMINDER_STATE';
const RENT_REMINDER_DAYS = [10, 15, 20, 25, 30]; // days of the month; a day a month does not have (30 February) sends nothing
const RENT_REMINDER_RETRY_STATUSES = ['failed'];
const RENT_PRIVATE_CHAT_PATTERN = /^[1-9]\d{0,19}$/;

// ---------- configuration ----------

/**
 * Member code -> private chat ID, from the Script Property. A malformed entry, the group chat's ID and an ID that two
 * people share are left out; an unreadable property is no chats at all.
 */
function readRentChats_(raw, groupChatId) {
  const chats = new Map();
  let parsed;
  try {
    parsed = JSON.parse(String(raw || 'null'));
  } catch (error) {
    return chats;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return chats;
  const owners = new Map();
  Object.keys(parsed).forEach(function (code) {
    const chat = parsed[code];
    if (code.length === 0 || code.length > 32 || typeof chat !== 'string' || !RENT_PRIVATE_CHAT_PATTERN.test(chat) || chat === groupChatId) return;
    owners.set(chat, (owners.get(chat) || 0) + 1);
    chats.set(code, chat);
  });
  chats.forEach(function (chat, code) {
    if (owners.get(chat) > 1) chats.delete(code);
  });
  return chats;
}

/** { enabled, dryRun, tokenOk, token, appUrl, chats }. Off unless the property says "true". */
function readRentNotifyConfig_() {
  const properties = PropertiesService.getScriptProperties();
  const telegram = readTelegramConfig_();
  return {
    enabled: String(properties.getProperty(RENT_NOTIFY_ENABLED_PROPERTY) || '').trim().toLowerCase() === 'true',
    dryRun: telegram.dryRun,
    tokenOk: telegram.missing.indexOf('TELEGRAM_BOT_TOKEN') === -1,
    token: telegram.token,
    appUrl: telegram.appUrl,
    chats: readRentChats_(properties.getProperty(RENT_CHATS_PROPERTY), telegram.chatId),
  };
}

function rentChatOf_(config, roommate) {
  return roommate ? config.chats.get(String(roommate.member_code)) || '' : '';
}

/** The one place a rent message is sent: to a private chat, through the shared Telegram sender. */
function sendRentMessage_(config, chatId, text) {
  return sendTelegramMessage_({ token: config.token, chatId: chatId, missing: [] }, text);
}

function rentMessageText_(lines, appUrl) {
  const text = lines.concat(appUrl ? ['Open ChoreNest: ' + appUrl] : []).join('\n');
  return text.length > TELEGRAM_MAX_TEXT ? text.slice(0, TELEGRAM_MAX_TEXT - 1) + '…' : text;
}

/** "Mar 2026" from "YYYY-MM". */
function rentMonthShort_(month) {
  return MONTH_NAMES[Number(month.slice(5, 7)) - 1] + ' ' + month.slice(0, 4);
}

// ---------- payment notifications ----------

/**
 * One message after a payment report ("reported", to the collecting admin) or its acknowledgement ("acknowledged", to
 * the payer). Called after the write is flushed and the lock released, only for a change that just happened, so a
 * duplicate or unchanged request never sends. The text names no amount and no comment. Never throws.
 * Returns { sent, skipped?, dryRun?, error?, text? }.
 */
function notifyRentPayment_(kind, payment, roommates) {
  try {
    const config = readRentNotifyConfig_();
    if (!config.enabled) return { sent: false, skipped: 'DISABLED' };
    const payer = roommates.filter(function (roommate) {
      return roommate.roommate_id === payment.roommate_id;
    })[0];
    const collector = rentCollector_(roommates);
    const recipient = kind === 'reported' ? collector : payer && payer.active === true ? payer : null;
    if (!recipient || !payer || (kind === 'reported' && recipient.roommate_id === payer.roommate_id)) return { sent: false, skipped: 'NO_RECIPIENT' };
    const chatId = rentChatOf_(config, recipient);
    if (!chatId) return { sent: false, skipped: 'NO_CHAT' };
    const month = rentMonthShort_(decodeMessage_(payment.month));
    const text = rentMessageText_(kind === 'reported'
      ? ['ChoreNest rent', String(payer.name) + ' reported a rent payment for ' + month + '. Review it in Rent, Inbox.']
      : ['ChoreNest rent', 'The collecting admin acknowledged your rent payment for ' + month + '.'], config.appUrl);
    if (config.dryRun) {
      console.log('Rent notification dry run: nothing sent.');
      return { sent: false, dryRun: true, text: text };
    }
    if (!config.tokenOk) return { sent: false, skipped: 'TELEGRAM_NOT_CONFIGURED' };
    const result = sendRentMessage_(config, chatId, text);
    console.log(result.ok ? 'Rent notification sent.' : 'Rent notification failed: ' + result.error);
    return result.ok ? { sent: true } : { sent: false, error: result.error };
  } catch (error) {
    console.error('RENT_NOTIFY_FAILED');
    return { sent: false, error: 'RENT_NOTIFY_FAILED' };
  }
}

// ---------- monthly reminders ----------

/** Reminders are on for a month without a row, for "update needed", and once a pause date has come. A stopped month stays off. */
function rentRemindersOn_(row, todayDay) {
  if (!row || row.status === 'update_needed') return true;
  if (isBlank_(row.pause_until)) return false;
  return berlinDay_(row.pause_until.getTime()) <= todayDay;
}

/**
 * Active roommates with a private chat whose reminders are on for `month`. Reads no payment: what someone reported or
 * the collecting admin acknowledged says nothing about whether the rent is paid in full.
 */
function rentReminderRecipients_(records, config, month, todayDay) {
  return records.ROOMMATES.filter(function (roommate) {
    return roommate.active === true && rentChatOf_(config, roommate) !== '' &&
      rentRemindersOn_(rentStatusRowOf_(records.RENT_STATUS, roommate.roommate_id, month), todayDay);
  });
}

function rentReminderText_(month, appUrl) {
  return rentMessageText_(['ChoreNest rent reminder', 'Your rent status for ' + rentMonthShort_(month) + ' is still "update needed". Update it, or pause reminders, in Rent.'], appUrl);
}

function readRentReminderState_(date) {
  try {
    const state = JSON.parse(PropertiesService.getScriptProperties().getProperty(RENT_REMINDER_STATE_KEY) || 'null');
    if (state && state.date === date && state.entries && typeof state.entries === 'object') return state;
  } catch (error) {
    // an unreadable value counts as no claim; the next real run replaces it
  }
  return { date: date, entries: {} };
}

/**
 * Under the script lock: reads the statuses, decides who is due and claims each of them for `date` unless already sent,
 * sending or possibly sent. Reading inside the lock means a pause saved a moment earlier (saving takes the same lock) is
 * seen, and one saved later waits until the claim is made. Returns { due, claimed } (roommates), or { skipped } or { error }.
 */
function claimRentReminders_(date, config, day) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return { skipped: 'BUSY' };
  try {
    const due = rentReminderRecipients_(SheetDb.listMany(['ROOMMATES', 'RENT_STATUS']), config, date.slice(0, 7), day);
    const state = readRentReminderState_(date);
    const claimed = due.filter(function (roommate) {
      const id = roommate.roommate_id;
      return !Object.prototype.hasOwnProperty.call(state.entries, id) || RENT_REMINDER_RETRY_STATUSES.indexOf(state.entries[id]) !== -1;
    });
    claimed.forEach(function (roommate) {
      state.entries[roommate.roommate_id] = 'sending';
    });
    if (claimed.length) PropertiesService.getScriptProperties().setProperty(RENT_REMINDER_STATE_KEY, JSON.stringify(state));
    return { due: due, claimed: claimed };
  } catch (error) {
    console.error(error.code || 'RENT_REMINDER_NOT_BUILT');
    return { error: 'RENT_REMINDER_NOT_BUILT' };
  } finally {
    lock.releaseLock();
  }
}

/** Under the script lock again: records how each claimed send ended. A claim that cannot be saved stays "sending", which blocks a retry. */
function finishRentReminders_(date, outcomes) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    console.error('RENT_REMINDER_STATE_NOT_SAVED');
    return;
  }
  try {
    const state = readRentReminderState_(date);
    Object.keys(outcomes).forEach(function (id) {
      if (state.entries[id] === 'sending') state.entries[id] = outcomes[id];
    });
    PropertiesService.getScriptProperties().setProperty(RENT_REMINDER_STATE_KEY, JSON.stringify(state));
  } catch (error) {
    console.error('RENT_REMINDER_STATE_NOT_SAVED');
  } finally {
    lock.releaseLock();
  }
}

/** Trigger handler. `event` is the time-driven trigger's event object; anything else is refused. */
function runRentReminder_(event) {
  if (!isReminderTrigger_(event, RENT_REMINDER_HANDLER)) {
    console.log('Rent reminder refused: not started by its trigger.');
    return { ok: false, error: 'NOT_A_TRIGGER' };
  }
  const result = runScheduledRentReminder_(new Date());
  monitorDetail_([result.skipped, result.dryRun ? 'dry_run' : '', result.error].filter(Boolean).join(' '));
  return result;
}

/**
 * The daily run. Never throws. Returns { ok, date, skipped?, dryRun?, due?, sent?, failed?, unconfirmed?, error?, text? }:
 *   skipped NOT_REMINDER_DAY | OUTSIDE_WINDOW | DISABLED | BUSY   nothing was sent
 * Counts only; who was reminded is never returned or logged.
 */
function runScheduledRentReminder_(now) {
  const day = berlinDay_(now.getTime());
  const date = new Date(day * CALENDAR_DAY_MS).toISOString().slice(0, 10);
  if (RENT_REMINDER_DAYS.indexOf(Number(date.slice(8, 10))) === -1) return { ok: true, date: date, skipped: 'NOT_REMINDER_DAY' };
  if (!isReminderWindow_(now)) return { ok: true, date: date, skipped: 'OUTSIDE_WINDOW' };
  let config;
  try {
    config = readRentNotifyConfig_();
  } catch (error) {
    console.error(error.code || 'RENT_REMINDER_NOT_BUILT');
    return { ok: false, date: date, error: 'RENT_REMINDER_NOT_BUILT' };
  }
  if (!config.enabled) return { ok: true, date: date, skipped: 'DISABLED' };
  const text = rentReminderText_(date.slice(0, 7), config.appUrl);
  if (config.dryRun) {
    // Nothing is claimed or sent, so there is nothing to protect: the statuses are read without the lock.
    try {
      const due = rentReminderRecipients_(SheetDb.listMany(['ROOMMATES', 'RENT_STATUS']), config, date.slice(0, 7), day);
      console.log('Rent reminder dry run: nothing sent.');
      return { ok: true, date: date, dryRun: true, due: due.length, text: text };
    } catch (error) {
      console.error(error.code || 'RENT_REMINDER_NOT_BUILT');
      return { ok: false, date: date, error: 'RENT_REMINDER_NOT_BUILT' };
    }
  }
  if (!config.tokenOk) return { ok: false, date: date, error: 'TELEGRAM_NOT_CONFIGURED' };
  const claim = claimRentReminders_(date, config, day);
  if (claim.error) return { ok: false, date: date, error: claim.error };
  if (claim.skipped) return { ok: false, date: date, skipped: claim.skipped };
  const due = claim.due;
  const outcomes = {};
  const counts = { sent: 0, failed: 0, unconfirmed: 0 };
  // The lock is released: Telegram is called without it.
  claim.claimed.forEach(function (roommate) {
    const result = sendRentMessage_(config, rentChatOf_(config, roommate), text);
    const status = result.delivered === 'yes' ? 'sent' : result.delivered === 'no' ? 'failed' : 'unconfirmed';
    outcomes[roommate.roommate_id] = status;
    counts[status] += 1;
  });
  finishRentReminders_(date, outcomes);
  console.log('Rent reminder ' + date + ': sent ' + counts.sent + ', failed ' + counts.failed + ', unconfirmed ' + counts.unconfirmed + '.');
  return { ok: counts.failed === 0 && counts.unconfirmed === 0, date: date, dryRun: false, due: due.length, sent: counts.sent, failed: counts.failed, unconfirmed: counts.unconfirmed };
}

// ---------- installing and previewing (owner only, through the editor wrappers) ----------

function rentReminderTriggers_() {
  return ScriptApp.getProjectTriggers().filter(function (trigger) {
    return trigger.getHandlerFunction() === RENT_REMINDER_HANDLER;
  });
}

/** Replaces any rent reminder trigger with exactly one: daily, REMINDER_HOUR, Europe/Berlin. Sends nothing; the run itself acts only on the reminder days. */
function installRentReminder_() {
  assertMaintenanceAllowed_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) throw appError_('BUSY', 'Another save is running. Try again in a moment.');
  try {
    rentReminderTriggers_().forEach(function (trigger) {
      ScriptApp.deleteTrigger(trigger);
    });
    ScriptApp.newTrigger(RENT_REMINDER_HANDLER).timeBased().everyDays(1).atHour(REMINDER_HOUR).inTimezone(REMINDER_TIME_ZONE).create();
  } finally {
    lock.releaseLock();
  }
  const summary = 'Rent reminder scheduled: daily between ' + REMINDER_HOUR + ':00 and ' + (REMINDER_HOUR + 1) + ':00 Berlin time; it sends only on the 10th, 15th, 20th, 25th and 30th.';
  console.log(summary);
  return summary;
}

function removeRentReminder_() {
  assertMaintenanceAllowed_();
  const triggers = rentReminderTriggers_();
  triggers.forEach(function (trigger) {
    ScriptApp.deleteTrigger(trigger);
  });
  const summary = triggers.length ? 'Rent reminder removed.' : 'There was no rent reminder to remove.';
  console.log(summary);
  return summary;
}

/** Owner-only check for the editor: what a run today would do, as counts and setting names. Never sends, never names anyone. */
function previewRentReminder_() {
  assertMaintenanceAllowed_();
  const config = readRentNotifyConfig_();
  const now = new Date();
  const day = berlinDay_(now.getTime());
  const records = SheetDb.listMany(['ROOMMATES', 'RENT_STATUS']);
  const month = new Date(day * CALENDAR_DAY_MS).toISOString().slice(0, 7);
  const missing = [];
  if (!config.tokenOk) missing.push('TELEGRAM_BOT_TOKEN');
  if (config.chats.size === 0) missing.push(RENT_CHATS_PROPERTY);
  const due = rentReminderRecipients_(records, config, month, day).length;
  return {
    enabled: config.enabled, dryRun: config.dryRun, chats: config.chats.size, due: due, missing: missing,
    wouldSend: config.enabled && !config.dryRun && missing.length === 0 && due > 0,
  };
}
